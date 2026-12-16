'use strict';

const { lstat, readFile } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { species } = require('../../data/zoo/catalog');
const { isAnimated, parseEmojiManifest } = require('../../data/zoo/emoji-manifest');
const { readEmojiManifest } = require('../../utils/zoo/discord-emoji');

const limits = { battle: 1024 * 1024, emoji: 256 * 1024, width: 128, height: 128 };

function gifDimensions(data) {
  if (data.length < 14 || !/^GIF8[79]a$/.test(data.toString('ascii', 0, 6))) return null;
  const width = data.readUInt16LE(6);
  const height = data.readUInt16LE(8);
  const colorTable = flags => flags & 128 ? 3 * 2 ** ((flags & 7) + 1) : 0;
  let at = 13 + colorTable(data[10]);
  let frames = 0;
  function skipBlocks() {
    while (at < data.length) {
      const size = data[at++];
      if (!size) return true;
      at += size;
    }
    return false;
  }
  while (at < data.length) {
    const block = data[at++];
    if (block === 0x3b) return frames >= 2 ? { width, height } : null;
    if (block === 0x21) {
      at++;
      if (!skipBlocks()) return null;
      continue;
    }
    if (block !== 0x2c || at + 9 >= data.length) return null;
    const left = data.readUInt16LE(at);
    const top = data.readUInt16LE(at + 2);
    const frameWidth = data.readUInt16LE(at + 4);
    const frameHeight = data.readUInt16LE(at + 6);
    if (!frameWidth || !frameHeight || left + frameWidth > width || top + frameHeight > height) return null;
    at += 10 + colorTable(data[at + 8]);
    if (!skipBlocks()) return null;
    frames++;
  }
  return null;
}

async function inspectAsset(data, type, limit) {
  if (data.length > limit) return { status: 'invalid', reason: 'byte limit' };
  let dimensions;
  if (type === 'gif') dimensions = gifDimensions(data);
  else if (data.length >= 24 && data.readBigUInt64BE() === 0x89504e470d0a1a0an && data.toString('ascii', 12, 16) === 'IHDR') {
    dimensions = { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  if (!dimensions || !dimensions.width || !dimensions.height || dimensions.width > limits.width ||
      dimensions.height > limits.height) return { status: 'invalid', reason: 'format, dimensions, or animation' };
  if (type === 'png') {
    try { await require('@napi-rs/canvas').loadImage(data); }
    catch { return { status: 'invalid', reason: 'read or decode failure' }; }
  }
  return { status: 'ready', bytes: data.length, ...dimensions };
}

async function readAsset(file, type, limit) {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > limit) return { status: 'invalid', reason: 'file type or byte limit' };
    return await inspectAsset(await readFile(file), type, limit);
  } catch (error) {
    if (error.code === 'ENOENT') return { status: 'missing' };
    return { status: 'invalid', reason: 'read or decode failure' };
  }
}

async function inventory(assetRoot, manifestPath = join(assetRoot, 'discord-emoji.json')) {
  let manifest = { applicationId: null, entries: new Map(), invalid: new Set(), errors: [] };
  try {
    manifest = parseEmojiManifest(await readEmojiManifest(manifestPath));
  } catch (error) {
    if (error.code !== 'ENOENT') manifest.errors.push('Discord emoji manifest could not be read as JSON');
  }
  const { applicationId, entries, invalid, errors } = manifest;
  const records = [];
  for (const animal of species) {
    const animated = isAnimated(animal);
    const ext = animated ? 'gif' : 'png';
    const battleFile = `battle/${animal.id}.png`;
    const emojiFile = `emoji/${animal.id}.${ext}`;
    const battle = await readAsset(join(assetRoot, battleFile), 'png', limits.battle);
    const emoji = await readAsset(join(assetRoot, emojiFile), ext, limits.emoji);
    const discord = invalid.has(animal.id) ? 'invalid' : entries.has(animal.id) ? 'ready' : 'missing';
    records.push({ id: animal.id, name: animal.name, kind: animal.kind, rank: animal.rank,
      fallback: animal.emoji, animated, battleFile, emojiFile, battle, emoji, discord });
  }
  const count = (rows, getStatus) => Object.fromEntries(['ready', 'missing', 'invalid'].map(status =>
    [status, rows.filter(row => getStatus(row) === status).length]));
  const summary = { species: records.length, battlePng: count(records, row => row.battle.status),
    staticEmoji: count(records.filter(row => !row.animated), row => row.emoji.status),
    animatedEmoji: count(records.filter(row => row.animated), row => row.emoji.status),
    discordMappings: count(records, row => row.discord) };
  const complete = !errors.length && Object.values(summary).filter(value => typeof value === 'object')
    .every(({ missing, invalid }) => missing === 0 && invalid === 0);
  return { applicationId, summary, errors, complete, records };
}

async function main() {
  const [root, manifest] = process.argv.slice(2).filter(arg => arg !== '--require-complete');
  const strict = process.argv.includes('--require-complete');
  const report = await inventory(resolve(root ?? 'assets/zoo'), manifest && resolve(manifest));
  console.log(JSON.stringify(report, null, 2));
  if (strict && !report.complete) process.exitCode = 1;
}

if (require.main === module) main().catch(error => {
  console.error('Asset inventory failed', error.code ?? error.name);
  process.exitCode = 1;
});
module.exports = { inventory, gifDimensions, inspectAsset, limits };
