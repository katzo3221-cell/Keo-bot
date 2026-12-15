'use strict';

const { lstat, readFile } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { species } = require('../../data/zoo/catalog');

const limits = { battle: 1024 * 1024, emoji: 256 * 1024, width: 128, height: 128 };
const animatedRanks = new Set(['DV', 'CL', 'UNQ']);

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

async function readAsset(file, type, limit) {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > limit) return { status: 'invalid', reason: 'file type or byte limit' };
    const data = await readFile(file);
    if (data.length > limit) return { status: 'invalid', reason: 'byte limit' };
    let dimensions;
    if (type === 'gif') dimensions = gifDimensions(data);
    else if (data.length >= 24 && data.readBigUInt64BE() === 0x89504e470d0a1a0an && data.toString('ascii', 12, 16) === 'IHDR') {
      dimensions = { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
    }
    if (!dimensions || !dimensions.width || !dimensions.height || dimensions.width > limits.width ||
        dimensions.height > limits.height) return { status: 'invalid', reason: 'format, dimensions, or animation' };
    if (type === 'png') await require('@napi-rs/canvas').loadImage(data);
    return { status: 'ready', bytes: data.length, ...dimensions };
  } catch (error) {
    if (error.code === 'ENOENT') return { status: 'missing' };
    return { status: 'invalid', reason: 'read or decode failure' };
  }
}

async function inventory(assetRoot) {
  let map = {};
  const errors = [];
  try {
    map = JSON.parse(await readFile(join(assetRoot, 'discord-emoji.json'), 'utf8'));
    if (!map || typeof map !== 'object' || Array.isArray(map)) {
      errors.push('discord-emoji.json must be an object keyed by species ID');
      map = {};
    }
  } catch (error) {
    if (error.code !== 'ENOENT') errors.push('discord-emoji.json could not be read as JSON');
  }

  const records = [];
  const knownSpecies = new Set(species.map(animal => animal.id));
  for (const id of Object.keys(map)) if (!knownSpecies.has(id)) errors.push(`Unknown emoji species: ${id}`);
  const usedIds = new Set();
  for (const animal of species) {
    const animated = animatedRanks.has(animal.rank);
    const ext = animated ? 'gif' : 'png';
    const battleFile = `battle/${animal.id}.png`;
    const emojiFile = `emoji/${animal.id}.${ext}`;
    const battle = await readAsset(join(assetRoot, battleFile), 'png', limits.battle);
    const emoji = await readAsset(join(assetRoot, emojiFile), ext, limits.emoji);
    const entry = Object.hasOwn(map, animal.id) ? map[animal.id] : undefined;
    let discord = 'missing';
    if (entry !== undefined) {
      if (typeof entry?.id === 'string' && /^[0-9]{17,20}$/.test(entry.id) &&
          /^[a-zA-Z0-9_]{2,32}$/.test(entry.name ?? '') && entry.animated === animated &&
          !usedIds.has(entry.id)) {
        discord = 'ready';
        usedIds.add(entry.id);
      } else discord = 'invalid';
    }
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
  return { summary, errors, complete, records };
}

async function main() {
  const args = process.argv.slice(2);
  const strict = args.includes('--require-complete');
  const root = args.find(arg => arg !== '--require-complete');
  const report = await inventory(resolve(root ?? 'assets/zoo'));
  console.log(JSON.stringify(report, null, 2));
  if (strict && !report.complete) process.exitCode = 1;
}

if (require.main === module) main().catch(error => {
  console.error('Asset inventory failed', error.code ?? error.name);
  process.exitCode = 1;
});
module.exports = { inventory, gifDimensions };
