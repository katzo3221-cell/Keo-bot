'use strict';

const groups = {
  hunting: ['hunt', 'h'],
  collection: ['zoo', 'z', 'zooid', 'col', 'collection', 'dex', 'pokedex'],
  battle: ['battle', 'b', 'team', 'select'],
  marketplace: ['sell', 'sellall'],
  blackjack: ['bj', 'blackjack'],
  slots: ['s', 'slots'],
  quiz: ['quiz'],
};
const keys = [...Object.keys(groups), 'commands'];
const byAlias = new Map();
for (const [group, names] of Object.entries(groups)) {
  for (const name of names) byAlias.set(name, group);
}
const validId = value => typeof value === 'string' &&
  /^[1-9]\d{16,19}$/.test(value) && BigInt(value) <= 18446744073709551615n;

function loadChannelRouting(env = process.env, log = console) {
  if (env.KEO_OFFICIAL_ROUTING_ENABLED !== '1') return null;
  const guildId = env.KEO_OFFICIAL_GUILD_ID;
  if (!validId(guildId)) {
    log.warn('[OfficialRouting] Missing or invalid target guild. Routing disabled.');
    return null;
  }
  if (env.KEO_OFFICIAL_SKM_JSON) {
    const config = loadChannelRouting({ ...env, KEO_OFFICIAL_SKM_JSON: undefined }, log);
    if (!config?.channels) return config;
    try {
      const rooms = JSON.parse(env.KEO_OFFICIAL_SKM_JSON);
      const reserved = new Set([guildId, ...Object.values(config.channels).flat()]);
      if (!Array.isArray(rooms) || rooms.length !== 3 || new Set(rooms).size !== 3 ||
          rooms.some(id => !validId(id) || reserved.has(id))) throw new Error();
      config.channels.skm = rooms;
    } catch {
      log.warn('[OfficialRouting] SKM rooms rejected. Keeping previous routing.');
    }
    return config;
  }
  // Keep the original map intact for a rollback to the single-channel build.
  if (env.KEO_OFFICIAL_ROOMS_JSON) {
    const base = { ...env, KEO_OFFICIAL_ROOMS_JSON: undefined };
    const original = loadChannelRouting(base, log);
    const expanded = loadChannelRouting({ ...base, KEO_OFFICIAL_CHANNELS_JSON: env.KEO_OFFICIAL_ROOMS_JSON }, log);
    if (original?.channels && expanded?.channels && keys.every(key => {
      const ids = expanded.channels[key];
      return (Array.isArray(ids) ? ids[0] : ids) === original.channels[key];
    })) return expanded;
    log.warn('[OfficialRouting] Expansion rejected. Using original routes.');
    return original;
  }
  const policy = env.KEO_OFFICIAL_DEFAULT_COMMAND_POLICY ?? 'commands';
  try {
    const channels = JSON.parse(env.KEO_OFFICIAL_CHANNELS_JSON);
    const list = id => Array.isArray(id) ? id : [id];
    if (!channels || typeof channels !== 'object' || Array.isArray(channels) ||
        Object.keys(channels).length !== keys.length ||
        !keys.every(key => {
          const ids = list(channels[key]);
          return ids.length >= 1 && ids.length <= 3 && ids.every(id => validId(id) && id !== guildId);
        }) ||
        !['commands', 'allow'].includes(policy)) {
      throw new Error('Invalid routes');
    }
    const ids = Object.values(channels).flat();
    if (new Set(ids).size !== ids.length) throw new Error('Overlapping routes');
    return { guildId, channels, policy };
  } catch {
    log.warn('[OfficialRouting] Invalid routes. Target guild commands paused except owner recovery.');
    return { guildId, channels: null };
  }
}

// All aliases of a command object share the same route, including newly added names.
function commandGroup(names) {
  for (const name of names) {
    const group = byAlias.get(name.toLowerCase());
    if (group) return group;
  }
  return null;
}

function checkChannelRouting(config, message, command, ownerRecovery) {
  if (!config || message.guildId !== config.guildId || ownerRecovery) return null;
  if (!config.channels) return { unavailable: true };
  const group = config.channels.skm && command.names.some(n => ['skm','shan'].includes(n.toLowerCase()))
    ? 'skm' : commandGroup(command.names);
  if (!group && config.policy === 'allow') return null;
  const destination = config.channels[group || 'commands'];
  if (!Array.isArray(destination)) return message.channelId === destination ? null : { destination };
  return destination.includes(message.channelId) ? null : { destination: destination[0], destinations: destination };
}

// Limit repeated notices without touching game cooldowns or storing unbounded user IDs.
function createNoticeLimiter() {
  const seen = new Map();
  return (uid, now = Date.now()) => {
    if (now < (seen.get(uid) || 0)) return false;
    seen.delete(uid);
    if (seen.size >= 1024) seen.delete(seen.keys().next().value);
    seen.set(uid, now + 5000);
    return true;
  };
}

module.exports = { loadChannelRouting, checkChannelRouting, createNoticeLimiter };

