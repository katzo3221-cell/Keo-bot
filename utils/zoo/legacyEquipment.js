'use strict';

const { isDeepStrictEqual } = require('node:util');

// data/shopItems.js at 1c26a7800cd4285dc7d8f5574fd9803c1511ee2e.
// These definitions describe retired equipment for migration records only.
const maxUses = Object.freeze({ sword1: 15, shield: 20, sword: 15, shield3: 35, armor5: 75, blade4: 50, sword2: 25 });
const isLegacyEquipment = id => typeof id === 'string' && Object.hasOwn(maxUses, id);
const owns = (record, key) => Object.hasOwn(record ?? {}, key);

function recordedInteger(raw) {
  const number = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function durability(user, id) {
  const raw = user.itemUses?.[id];
  if (!owns(user.itemUses, id) || raw === undefined) {
    // The historical equipment consumer used maxUses only for undefined.
    return { status: 'missing', source: 'historical-default', remaining: maxUses[id] };
  }
  const remaining = recordedInteger(raw);
  return remaining === null ? { status: 'unresolved', source: 'itemUses', raw }
    : { status: 'recorded', source: 'itemUses', remaining, raw };
}

function legacyEquipment(user, existing = {}, quarantine) {
  const slots = new Map();
  for (const [index, id] of (user.items ?? []).entries()) {
    if (!isLegacyEquipment(id)) continue;
    if (!slots.has(id)) slots.set(id, []);
    slots.get(id).push(index);
  }

  const source = new Map();
  for (const [index, entry] of (quarantine ?? []).entries()) {
    if (!isLegacyEquipment(entry.key)) continue;
    const key = `${entry.area}:${entry.key}`;
    if (!source.has(key)) source.set(key, []);
    source.get(key).push({ index, value: entry.value });
  }
  const resolved = new Set();
  let archive = existing;
  for (const [id, historicalMaxUses] of Object.entries(maxUses)) {
    let { stored, equipped } = existing[id] ?? {};
    const raw = user.storedItems?.[id];
    const count = recordedInteger(raw);
    const storage = source.get(`storedItems:${id}`) ?? [];
    if (!stored && count > 0 &&
        (!quarantine || (storage.length === 1 && isDeepStrictEqual(storage[0].value, raw)))) {
      stored = { source: 'storedItems', quantity: count, raw };
      for (const { index } of storage) resolved.add(index);
    }
    const occurrences = slots.get(id) ?? [];
    const equipment = source.get(`items:${id}`) ?? [];
    const uses = user.itemUses?.[id];
    if (!equipped && occurrences.length && (!quarantine || (equipment.length === occurrences.length &&
        equipment.every(entry => isDeepStrictEqual(entry.value, uses) || (uses === undefined && entry.value === null))))) {
      const remaining = durability(user, id);
      equipped = { source: 'items', slots: occurrences, durability: remaining };
      if (remaining.status !== 'unresolved') for (const { index } of equipment) resolved.add(index);
    }
    if (stored !== existing[id]?.stored || equipped !== existing[id]?.equipped) {
      if (archive === existing) archive = { ...existing };
      archive[id] = { historicalMaxUses, status: 'archived', ...(stored && { stored }), ...(equipped && { equipped }) };
    }
  }
  return { archive, resolved };
}

module.exports = { isLegacyEquipment, legacyEquipment, recordedInteger };
