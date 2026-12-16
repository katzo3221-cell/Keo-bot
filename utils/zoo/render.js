'use strict';

const { readFile, stat } = require('node:fs/promises');
const { join } = require('node:path');
const { byId } = require('../../data/zoo/catalog');

const queue = [];
const maxQueue = 6;
const maxSprites = 48;
const maxQueueWaitMs = 1400;
// Native Canvas initialization and font discovery can exceed the queue budget
// on a cold instance. Only running jobs get the longer render deadline.
const maxRenderMs = 4000;
let busy = false;
const sprites = new Map();
const lastReport = new Map();
let surface;

function reportBattleRender(event, fields) {
  const now = performance.now();
  if (now - (lastReport.get(event) ?? -Infinity) < 30000) return;
  lastReport.set(event, now);
  console.info('[Zoo] Battle render', { event, ...fields });
}

function sprite(id, loadImage) {
  if (sprites.has(id)) {
    const cached = sprites.get(id);
    sprites.delete(id);
    sprites.set(id, cached);
    return cached;
  }
  if (sprites.size >= maxSprites) sprites.delete(sprites.keys().next().value);
  const path = join(__dirname, '..', '..', 'assets', 'zoo', 'battle', `${id}.png`);
  const decoded = (async () => {
    if ((await stat(path)).size > 1024 * 1024) return null;
    const buffer = await readFile(path);
    if (buffer.length < 24 || buffer.length > 1024 * 1024 ||
        buffer.readBigUInt64BE(0) !== 0x89504e470d0a1a0an ||
        buffer.toString('ascii', 12, 16) !== 'IHDR' ||
        buffer.readUInt32BE(16) > 128 || buffer.readUInt32BE(20) > 128) return null;
    return loadImage(buffer);
  })().catch(() => null);
  sprites.set(id, decoded);
  return decoded;
}

async function draw(job) {
  const { outcome } = job;
  job.stage = 'native-canvas-load';
  const nativeStarted = performance.now();
  let native;
  try {
    native = require('@napi-rs/canvas');
  } finally {
    job.nativeLoadMs = Math.round(performance.now() - nativeStarted);
  }
  const { createCanvas, loadImage, PngFilter } = native;
  job.stage = 'canvas-draw';
  // The single renderer never paints a second scene until encoding completes.
  if (surface?.factory !== createCanvas) surface = { factory: createCanvas, canvas: createCanvas(720, 480) };
  const { canvas } = surface;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#111930';
  ctx.fillRect(0, 0, 720, 480);
  ctx.font = 'bold 28px sans-serif';
  ctx.fillStyle = '#f1f5ff';
  ctx.fillText(outcome.winner === null ? 'Draw' : `Team ${outcome.winner + 1} wins`, 28, 52);
  ctx.font = '18px sans-serif';
  ctx.fillText(`Rounds: ${outcome.rounds}`, 28, 86);
  for (const [side, team] of outcome.teams.entries()) {
    const x = 28 + side * 350;
    for (const [position, unit] of team.entries()) {
      const y = 140 + 105 * position;
      const animal = byId[unit.id] ?? { id: 'zoo-boss', emoji: '🐲', name: 'Zoo Boss' };
      ctx.fillStyle = side === 0 ? '#80e2c3' : '#e8b1ff';
      ctx.font = 'bold 20px sans-serif';
      job.stage = 'sprite-decode';
      const spriteStarted = performance.now();
      const image = await sprite(animal.id, loadImage);
      job.spriteMs += performance.now() - spriteStarted;
      job.stage = 'canvas-draw';
      if (image && image.width <= 128 && image.height <= 128) {
        ctx.drawImage(image, x, y - 25, 32, 32);
        ctx.fillText(animal.name, x + 38, y, 265);
      } else {
        job.spriteFallbacks++;
        ctx.fillText(`${animal.emoji} ${animal.name}`, x, y, 300);
      }
      ctx.fillStyle = '#303c59';
      ctx.fillRect(x, y + 14, 275, 12);
      ctx.fillStyle = '#69d49e';
      ctx.fillRect(x, y + 14, 275 * unit.hp / unit.maxHp, 12);
      ctx.fillStyle = '#f1f5ff';
      ctx.font = '16px sans-serif';
      ctx.fillText(`${unit.hp} / ${unit.maxHp} HP`, x, y + 51);
    }
  }
  job.stage = 'png-encode';
  const encodeStarted = performance.now();
  try {
    return await canvas.encode('png', { compressionLevel: 1, filters: PngFilter.Sub });
  } finally {
    job.encodeMs = Math.round(performance.now() - encodeStarted);
  }
}

function finish(job, event, png = null) {
  if (job.done) return;
  job.done = true;
  clearTimeout(job.timer);
  const now = performance.now();
  const elapsedMs = Math.round(now - job.queuedAt);
  const metrics = { elapsedMs, queueMs: job.queueMs ?? elapsedMs, stage: job.stage,
    renderMs: job.startedAt === undefined ? 0 : Math.round(now - job.startedAt),
    nativeLoadMs: job.nativeLoadMs, spriteMs: Math.round(job.spriteMs), spriteFallbacks: job.spriteFallbacks,
    encodeMs: job.encodeMs, pngBytes: png?.length ?? 0 };
  reportBattleRender(event, metrics);
  if (job.spriteFallbacks) reportBattleRender('sprite-fallback', metrics);
  job.resolve(png);
}

async function drain() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length) {
      const job = queue.shift();
      clearTimeout(job.timer);
      const startedAt = performance.now();
      const waited = startedAt - job.queuedAt;
      if (waited >= maxQueueWaitMs) {
        finish(job, 'queue-timeout');
        continue;
      }
      job.startedAt = startedAt;
      job.queueMs = Math.round(waited);
      job.timer = setTimeout(() => finish(job, 'render-timeout'), maxRenderMs).unref();
      try {
        const png = await draw(job);
        if (performance.now() - startedAt >= maxRenderMs) finish(job, 'render-timeout');
        else finish(job, 'rendered', png);
      } catch {
        surface = undefined;
        finish(job, job.stage);
      }
    }
  } finally {
    busy = false;
  }
}

function render(outcome) {
  if (queue.length >= maxQueue) {
    reportBattleRender('queue-full', { queued: queue.length });
    return Promise.resolve(null);
  }
  return new Promise(resolve => {
    const job = { outcome, resolve, queuedAt: performance.now(), stage: 'queue', spriteMs: 0, spriteFallbacks: 0 };
    job.timer = setTimeout(() => {
      const position = queue.indexOf(job);
      if (position >= 0) queue.splice(position, 1);
      finish(job, 'queue-timeout');
    }, maxQueueWaitMs).unref();
    queue.push(job);
    void drain();
  });
}

module.exports = { render, reportBattleRender };
