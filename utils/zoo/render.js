'use strict';

const { readFile, stat } = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { byId } = require('../../data/zoo/catalog');
const memory = require('./memory');
const { renderTelemetry } = require('./telemetry');

const queue = [];
const maxQueue = 6;
const maxSprites = 48;
const maxQueueWaitMs = 1400;
const maxRenderMs = 4000;
// The constrained soak observed first native Canvas work over four seconds.
// Keep the longer deadline exclusive to the first native load.
const coldRenderMs = 6500;
let busy = false;
const sprites = new Map();
const lastReport = new Map();
let surface;
let lastPng;
let activeRenders = 0;
let nativeLoaded = false;

const battleFonts = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf',
];

function loadCanvas() {
  if (nativeLoaded || process.platform !== 'linux' || process.env.DISABLE_SYSTEM_FONTS_LOAD !== undefined ||
      require.cache[require.resolve('@napi-rs/canvas')] || !battleFonts.every(existsSync)) return require('@napi-rs/canvas');

  // Battle cards need their normal Latin fonts and emoji fallback. Avoid scanning
  // and retaining the entire system font set when those faces are available.
  process.env.DISABLE_SYSTEM_FONTS_LOAD = '1';
  let native;
  try {
    native = require('@napi-rs/canvas');
  } finally {
    delete process.env.DISABLE_SYSTEM_FONTS_LOAD;
  }
  try {
    if (battleFonts.every(path => native.GlobalFonts.registerFromPath(path))) return native;
  } catch {
    // Use the library's normal system font discovery if registration fails.
  }
  native.GlobalFonts.enableSystemFonts(['/usr/local/share/fonts', join(require('node:os').homedir(), '.fonts')]);
  return native;
}

function trimSprites(limit) {
  while (sprites.size > limit) sprites.delete(sprites.keys().next().value);
}

function pressureLimits() {
  const state = memory.memoryPressure();
  if (state === 'normal') return { sprites: maxSprites, queue: maxQueue };
  lastPng = undefined;
  const elevated = state === 'elevated';
  trimSprites(elevated ? 12 : 0);
  if (!elevated && !activeRenders) surface = undefined;
  return { sprites: elevated ? 12 : 0, queue: elevated ? 2 : 0 };
}

function reportBattleRender(event, fields) {
  if (renderTelemetry.hasSubscribers) {
    renderTelemetry.publish({ event, ...fields, activeRenders, queueLength: queue.length, spriteCount: sprites.size });
  }
  const now = performance.now();
  if (now - (lastReport.get(event) ?? -Infinity) < 30000) return;
  lastReport.set(event, now);
  console.info('[Zoo] Battle render', { event, ...fields });
}

function sprite(id, loadImage, limit) {
  if (sprites.has(id)) {
    const cached = sprites.get(id);
    sprites.delete(id);
    sprites.set(id, cached);
    return cached;
  }
  trimSprites(limit - 1);
  const path = join(__dirname, '..', '..', 'assets', 'zoo', 'battle', `${id}.png`);
  const decoded = (async () => {
    if ((await stat(path)).size > 1024 * 1024) return null;
    const buffer = await readFile(path);
    if (buffer.length < 24 || buffer.length > 1024 * 1024 ||
        buffer.readBigUInt64BE(0) !== 0x89504e470d0a1a0an ||
        buffer.toString('ascii', 12, 16) !== 'IHDR' ||
        buffer.readUInt32BE(16) > 128 || buffer.readUInt32BE(20) > 128) return null;
    return loadImage(buffer);
  })().catch(() => null).then(image => {
    if (sprites.get(id) === decoded) sprites.set(id, image);
    return image;
  });
  sprites.set(id, decoded);
  return decoded;
}

async function draw(job) {
  const { outcome } = job;
  job.stage = 'native-canvas-load';
  const nativeStarted = performance.now();
  let native;
  try {
    native = loadCanvas();
    nativeLoaded = true;
  } finally {
    job.nativeLoadMs = Math.round(performance.now() - nativeStarted);
  }
  const { createCanvas, loadImage, PngFilter } = native;
  const key = JSON.stringify([outcome.winner, outcome.rounds, outcome.teams.map(team =>
    team.map(({ id, hp, maxHp }) => [id, hp, maxHp]))]);
  if (lastPng?.factory === createCanvas && lastPng.key === key && performance.now() < lastPng.expiresAt) {
    job.cacheHit = true;
    return lastPng.png;
  }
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
  ctx.font = 'bold 20px sans-serif';
  for (const [side, team] of outcome.teams.entries()) {
    const x = 28 + side * 350;
    for (const [position, unit] of team.entries()) {
      const y = 140 + 105 * position;
      const animal = byId[unit.id] ?? { id: 'zoo-boss', emoji: '🐲', name: 'Zoo Boss' };
      ctx.fillStyle = side === 0 ? '#80e2c3' : '#e8b1ff';
      job.stage = 'sprite-decode';
      const spriteStarted = performance.now();
      const cached = sprite(animal.id, loadImage, job.spriteLimit);
      const image = cached instanceof Promise ? await cached : cached;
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
    }
  }
  ctx.fillStyle = '#f1f5ff';
  ctx.font = '16px sans-serif';
  for (const [side, team] of outcome.teams.entries()) {
    for (const [position, unit] of team.entries()) {
      ctx.fillText(`${unit.hp} / ${unit.maxHp} HP`, 28 + side * 350, 191 + 105 * position);
    }
  }
  if (memory.memoryPressure() === 'emergency') return null;
  job.stage = 'png-encode';
  const encodeStarted = performance.now();
  try {
    const png = await canvas.encode('png', { compressionLevel: 1, filters: PngFilter.Sub });
    if (png.length <= 131072 && memory.memoryPressure() === 'normal') {
      lastPng = { key, png, factory: createCanvas, expiresAt: performance.now() + 10000 };
    }
    return png;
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
    encodeMs: job.encodeMs, cacheHit: Boolean(job.cacheHit), pngBytes: png?.length ?? 0 };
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
      const { sprites: spriteLimit } = pressureLimits();
      if (!spriteLimit) {
        finish(job, 'memory-backpressure');
        continue;
      }
      job.spriteLimit = spriteLimit;
      activeRenders++;
      job.startedAt = startedAt;
      job.queueMs = Math.round(waited);
      const deadline = nativeLoaded ? maxRenderMs : coldRenderMs;
      job.timer = setTimeout(() => finish(job, 'render-timeout'), deadline).unref();
      try {
        const png = await draw(job);
        if (performance.now() - startedAt >= deadline) finish(job, 'render-timeout');
        else finish(job, png ? 'rendered' : 'memory-backpressure', png);
      } catch {
        surface = undefined;
        finish(job, job.stage);
      } finally {
        activeRenders--;
        pressureLimits();
      }
    }
  } finally {
    busy = false;
  }
}

// Only release references between jobs; never disturb an in-flight draw/encode.
function releaseIdleCache() {
  if (busy || activeRenders || queue.length) return false;
  sprites.clear();
  surface = undefined;
  lastPng = undefined;
  return true;
}

function render(outcome) {
  const limit = pressureLimits().queue;
  if (!limit) {
    reportBattleRender('memory-backpressure', { queued: queue.length });
    return Promise.resolve(null);
  }
  if (queue.length >= limit) {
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

module.exports = { render, reportBattleRender, releaseIdleCache };
