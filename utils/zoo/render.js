'use strict';

const { readFile, stat } = require('node:fs/promises');
const { join } = require('node:path');
const { byId } = require('../../data/zoo/catalog');

const queue = [];
const maxQueue = 6;
const maxSprites = 48;
const maxRenderMs = 1400;
let busy = false;
const sprites = new Map();
let surface;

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

async function draw(outcome) {
  const { createCanvas, loadImage, PngFilter } = require('@napi-rs/canvas');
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
      const image = await sprite(animal.id, loadImage);
      if (image && image.width <= 128 && image.height <= 128) {
        ctx.drawImage(image, x, y - 25, 32, 32);
        ctx.fillText(animal.name, x + 38, y, 265);
      } else ctx.fillText(`${animal.emoji} ${animal.name}`, x, y, 300);
      ctx.fillStyle = '#303c59';
      ctx.fillRect(x, y + 14, 275, 12);
      ctx.fillStyle = '#69d49e';
      ctx.fillRect(x, y + 14, 275 * unit.hp / unit.maxHp, 12);
      ctx.fillStyle = '#f1f5ff';
      ctx.font = '16px sans-serif';
      ctx.fillText(`${unit.hp} / ${unit.maxHp} HP`, x, y + 51);
    }
  }
  return canvas.encode('png', { compressionLevel: 1, filters: PngFilter.Sub });
}

async function drain() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length) {
      const job = queue.shift();
      if (performance.now() >= job.deadline) {
        job.finish(null);
        continue;
      }
      try { job.finish(await draw(job.outcome)); }
      catch { surface = undefined; job.finish(null); }
    }
  } finally {
    busy = false;
  }
}

function render(outcome) {
  if (queue.length >= maxQueue) return Promise.resolve(null);
  return new Promise(resolve => {
    const job = {
      outcome,
      deadline: performance.now() + maxRenderMs,
      finish(png) {
        clearTimeout(timeout);
        resolve(performance.now() < job.deadline ? png : null);
      },
    };
    const timeout = setTimeout(() => {
      const position = queue.indexOf(job);
      if (position >= 0) queue.splice(position, 1);
      job.finish(null);
    }, maxRenderMs).unref();
    queue.push(job);
    void drain();
  });
}

module.exports = { render };
