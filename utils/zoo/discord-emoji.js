'use strict';

const { open } = require('node:fs/promises');
const { byId } = require('../../data/zoo/catalog');
const { parseEmojiManifest } = require('../../data/zoo/emoji-manifest');
const { enabled } = require('./migration');

const cache = new WeakMap();
const manifestSize = 64 * 1024;
const refreshMs = 5 * 60 * 1000;
const retryMs = 60 * 1000;

async function readEmojiManifest(file) {
  const handle = await open(file, 'r');
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > manifestSize) return null;
    const buffer = Buffer.alloc(manifestSize + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
    if (bytesRead > manifestSize) return null;
    return JSON.parse(buffer.toString('utf8', 0, bytesRead));
  } finally {
    await handle.close();
  }
}

function createEmojiResolver(application, { read, now = Date.now }) {
  let manifest;
  let pending;
  let verified = new Map();
  let expiresAt = 0;

  function refresh() {
    if (pending) return pending;
    if (now() < expiresAt) return Promise.resolve();
    pending = Promise.resolve().then(async () => {
      if (!manifest) manifest = parseEmojiManifest(await read());
      if (manifest.applicationId !== application.id || !manifest.entries.size) {
        expiresAt = Infinity;
        return;
      }

      const owned = await application.emojis.fetch(undefined, { cache: false });
      const next = new Map();
      for (const [species, entry] of manifest.entries) {
        const emoji = owned.get(entry.id);
        if (emoji && emoji.available !== false && Boolean(emoji.animated) === entry.animated && emoji.name === entry.name) {
          next.set(species, `<${entry.animated ? 'a' : ''}:${entry.name}:${entry.id}>`);
        }
      }
      verified = next;
      expiresAt = now() + refreshMs;
    }).catch(() => {
      verified = new Map();
      expiresAt = now() + retryMs;
    }).finally(() => { pending = undefined; });
    return pending;
  }

  function get(id) {
    const fallback = Object.hasOwn(byId, id) ? byId[id].emoji : '🐲';
    if (now() >= expiresAt) {
      void refresh();
      return fallback;
    }
    return verified.get(id) ?? fallback;
  }

  return { get, refresh };
}

function resolverFor(client) {
  const file = process.env.ZOO_DISCORD_EMOJI_MANIFEST;
  if (!enabled() || !file || !client?.application?.emojis) return null;
  if (!cache.has(client)) cache.set(client, createEmojiResolver(client.application, { read: () => readEmojiManifest(file) }));
  return cache.get(client);
}

function animalEmoji(client, id) {
  return resolverFor(client)?.get(id) ?? (Object.hasOwn(byId, id) ? byId[id].emoji : '🐲');
}

function warmZooEmojis(client) {
  return resolverFor(client)?.refresh();
}

module.exports = { animalEmoji, createEmojiResolver, warmZooEmojis, readEmojiManifest };
