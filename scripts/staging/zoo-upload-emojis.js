'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { readFile, rename, rm, writeFile } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { parseArgs } = require('node:util');
const { species } = require('../../data/zoo/catalog');
const { isAnimated, parseEmojiManifest } = require('../../data/zoo/emoji-manifest');
const { applicationId } = require('../../staging/zoo-v2/discord-emoji.staging.json');
const { inspectAsset, limits } = require('./zoo-assets');

const repo = resolve(__dirname, '../..');
const api = 'https://discord.com/api/v10';
const emojiRoute = `/applications/${applicationId}/emojis`;
const maxRateLimitRetries = 8;
const maxRetryDelayMs = 15 * 60 * 1000;

async function loadPlan(assetRoot) {
  const entries = [];
  for (const animal of species) {
    const animated = isAnimated(animal);
    const type = animated ? 'gif' : 'png';
    const file = join('emoji', `${animal.id}.${type}`);
    const data = await readFile(join(assetRoot, file));
    const asset = await inspectAsset(data, type, limits.emoji);
    if (asset.status !== 'ready' || asset.width !== limits.width || asset.height !== limits.height) {
      throw new Error(`Invalid 128×128 emoji asset: ${file}`);
    }
    const digest = createHash('sha256').update(data).digest('hex');
    const name = `zoo_${animal.id.slice(0, 11)}_${digest.slice(0, 16)}`;
    entries.push({ id: animal.id, name, animated, file, type, digest, data });
  }
  if (new Set(entries.map(entry => entry.name)).size !== entries.length) {
    throw new Error('Duplicate emoji names in upload plan');
  }
  return entries;
}

function discordRequest(token, request, sleep) {
  return async function send(method, route, payload) {
    for (let attempt = 0; ; attempt++) {
      let response;
      try {
        response = await request(api + route, {
          method,
          headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
          body: payload && JSON.stringify(payload),
          redirect: 'error',
          signal: AbortSignal.timeout(20_000),
        });
      } catch {
        throw new Error(`Discord request failed for ${method} ${route}. Rerun to reconcile the current emoji list.`);
      }
      if (response.ok) return response.json();
      if (response.status !== 429) {
        throw new Error(`Discord returned HTTP ${response.status} for ${method} ${route}. Rerun to reconcile the current emoji list.`);
      }
      const body = await response.json().catch(() => null);
      const retryAfter = [body?.retry_after, response.headers.get('Retry-After')]
        .filter(value => value != null && value !== '')
        .map(Number)
        .filter(value => Number.isFinite(value) && value >= 0);
      const wait = retryAfter.length ? Math.ceil(Math.max(...retryAfter) * 1000) : 1000 * 2 ** attempt;
      if (attempt >= maxRateLimitRetries || wait > maxRetryDelayMs) {
        throw new Error('Discord rate limit retry budget exceeded. Rerun after the rate limit clears.');
      }
      await sleep(Math.max(250, wait));
    }
  };
}

function verifiedEntry(expected, emoji) {
  if (!emoji || emoji.name !== expected.name || !/^\d{17,20}$/.test(emoji.id ?? '') ||
      typeof emoji.id !== 'string' || (emoji.animated ?? false) !== expected.animated || emoji.available === false) {
    throw new Error(`Unexpected or unavailable Discord emoji for ${expected.id}`);
  }
  return { id: emoji.id, name: emoji.name, animated: expected.animated };
}

async function upload(plan, { token, botId, request = fetch, sleep = delay, save }) {
  if (!token || botId !== applicationId) {
    throw new Error('Supply ZOO_STAGE_BOT_TOKEN and the pinned ZOO_STAGE_BOT_ID for the dedicated test bot');
  }
  const send = discordRequest(token, request, sleep);
  const bot = await send('GET', '/users/@me');
  if (bot?.bot !== true || bot.id !== applicationId) throw new Error('Discord token belongs to the wrong bot');
  const application = await send('GET', '/oauth2/applications/@me');
  if (application?.id !== applicationId) throw new Error('Discord token belongs to the wrong application');

  const { items } = await send('GET', emojiRoute);
  if (!Array.isArray(items)) throw new Error('Discord application emoji list did not contain items');
  const byName = new Map();
  const manifest = { applicationId, species: Object.fromEntries(plan.map(entry => [entry.id, null])) };
  const ids = new Set();
  function record(entry, remote) {
    const verified = verifiedEntry(entry, remote);
    if (ids.has(verified.id)) throw new Error(`Duplicate Discord ID for ${entry.id}`);
    ids.add(verified.id);
    manifest.species[entry.id] = verified;
  }
  for (const item of items) {
    const matches = byName.get(item.name) ?? [];
    matches.push(item);
    byName.set(item.name, matches);
  }
  for (const entry of plan) {
    const matches = byName.get(entry.name) ?? [];
    if (matches.length > 1) throw new Error(`Duplicate Discord emoji name: ${entry.name}`);
    if (matches.length) record(entry, matches[0]);
  }

  await save(manifest);
  const reused = ids.size;
  for (const entry of plan) {
    if (manifest.species[entry.id]) continue;
    const remote = await send('POST', emojiRoute, {
      name: entry.name,
      image: `data:image/${entry.type};base64,${entry.data.toString('base64')}`,
    });
    record(entry, remote);
    await save(manifest);
  }
  return { reused, created: ids.size - reused };
}

async function writeManifest(path, manifest) {
  const parsed = parseEmojiManifest(manifest);
  if (parsed.invalid.size || parsed.errors.length) throw new Error('Generated Discord emoji manifest is invalid');
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    'dry-run': { type: 'boolean' }, apply: { type: 'boolean' },
    'asset-root': { type: 'string' }, manifest: { type: 'string' },
  } });
  if (values.apply && values['dry-run']) throw new Error('Choose either --dry-run or --apply');
  if (values.apply && !values.manifest) throw new Error('--apply requires an output path via --manifest');
  if (!values.apply && values.manifest) throw new Error('--manifest is an output path for --apply');
  const plan = await loadPlan(resolve(values['asset-root'] ?? join(repo, 'assets/zoo')));
  if (!values.apply) {
    const assets = plan.map(({ id, name, animated, file, digest, data }) =>
      ({ id, name, animated, file, sha256: digest, bytes: data.length }));
    console.log(JSON.stringify({ mode: 'dry-run', applicationId, pending: assets.length, assets }, null, 2));
    return;
  }

  const path = resolve(values.manifest);
  const result = await upload(plan, {
    token: process.env.ZOO_STAGE_BOT_TOKEN,
    botId: process.env.ZOO_STAGE_BOT_ID,
    save: manifest => writeManifest(path, manifest),
  });
  console.log(JSON.stringify({ applicationId, manifest: path, ...result }, null, 2));
}

if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

module.exports = { upload };
