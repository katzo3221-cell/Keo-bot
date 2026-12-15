'use strict';

const { byId } = require('./catalog');

const isSnowflake = value => typeof value === 'string' && /^\d{17,20}$/.test(value);
const isAnimated = animal => ['DV', 'CL', 'UNQ'].includes(animal.rank);
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));

function parseEmojiManifest(value) {
  const entries = new Map();
  const invalid = new Set();
  const errors = [];
  if (!object(value) || !isSnowflake(value.applicationId) || !object(value.species)) {
    return { applicationId: null, entries, invalid, errors: ['Expected applicationId and a species object'] };
  }

  const owners = new Map();
  for (const [id, entry] of Object.entries(value.species)) {
    if (!Object.hasOwn(byId, id)) {
      errors.push(`Unknown emoji species: ${id}`);
      continue;
    }
    if (entry === null) continue;
    if (!object(entry) || !isSnowflake(entry.id) || typeof entry.name !== 'string' ||
        !/^[a-zA-Z0-9_]{2,32}$/.test(entry.name) || entry.animated !== isAnimated(byId[id])) {
      invalid.add(id);
      continue;
    }
    const prior = owners.get(entry.id);
    if (prior) {
      invalid.add(prior);
      invalid.add(id);
      entries.delete(prior);
      continue;
    }
    owners.set(entry.id, id);
    entries.set(id, { id: entry.id, name: entry.name, animated: entry.animated });
  }
  return { applicationId: value.applicationId, entries, invalid, errors };
}

module.exports = { isAnimated, parseEmojiManifest };
