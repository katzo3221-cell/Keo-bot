'use strict';

const { isDeepStrictEqual } = require('node:util');
const original = require('../../data/animals');
const { findItemById } = require('../../data/shopItems');
const { byId } = require('../../data/zoo/catalog');
const { equipment, safeAdd, safeProduct } = require('./rules');
const { isLegacyEquipment, legacyEquipment, recordedInteger } = require('./legacyEquipment');

const VERSION = 2;
const originalKeys = new Map(original.flatMap(animal => [[animal.name, animal.id], [animal.id, animal.id]]));
// data/animals.js at 00a79b86d1060fe9f227a68079e7fd28cd6b4893, removed at 1062b12.
const verifiedAliases = new Map([['worm', 'worm'], ['တီကောင်လေး (Common)', 'worm']]);
for (const id of verifiedAliases.values()) {
  if (!Object.hasOwn(byId, id) || byId[id].kind !== 'active') throw new Error('Invalid Zoo migration alias');
}
const migrationAnimal = key => verifiedAliases.get(key) ?? originalKeys.get(key);
const enabled = () => process.env.ZOO_V2_ENABLED === '1';

function newState(historyKnown) {
  return {
    version: VERSION, owned: {}, discoveries: {}, equipment: {}, equipped: {}, quarantine: [], claimed: [],
    locks: {}, team: [], keepOne: true, zone: '01', targets: {}, pity: { L: 0, M: 0, DV: 0 },
    totalHunts: 0, totalAnimalRolls: 0, historicalHuntsKnown: historyKnown, huntsSinceVerification: 0,
    nextHuntAt: 0, shards: 0, qualifyingPveWins: 0, strategy: 'Balanced',
  };
}

function storeEquipment(state, code, durability, quantity = 1) {
  const stack = state.equipment[code] ??= {};
  stack[durability] = safeAdd(stack[durability] ?? 0, quantity);
}

function quantity(value) {
  if (typeof value === 'string' && /^\s*\d+\s*$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function discover(state, id) {
  state.discoveries[id] ??= { at: null, source: 'migration' };
}

function migrationQuantity(key, value) {
  return verifiedAliases.has(key) ? recordedInteger(value) || null : quantity(value);
}

function restoreInventory(state, key, amount) {
  const id = migrationAnimal(key);
  const count = migrationQuantity(key, amount);
  if (!id || !count) return false;
  state.owned[id] = safeAdd(state.owned[id] ?? 0, count);
  discover(state, id);
  return true;
}

function planTeam(rawTeam, owned, resolve) {
  const team = [];
  const duplicates = [];
  const unresolved = [];
  for (const [slot, key] of rawTeam.entries()) {
    const id = resolve(key);
    if (!id || !owned[id]) unresolved.push({ area: 'battleTeam', key: String(key), slot });
    else if (team.includes(id)) duplicates.push({ slot, id, key });
    else if (team.length < 3) team.push(id);
    else unresolved.push({ area: 'battleTeam', key: String(key), slot });
  }
  return { team, duplicates, unresolved };
}

function redundantTeamSlots(user, state, quarantine) {
  // Reconstruct only the original acceptance rules to prove a redundant slot.
  // Never use this plan as the current team. A player may have edited it.
  if (!quarantine.some(row => row.area === 'battleTeam')) return new Map();
  const imported = {};
  for (const [key, value] of Object.entries(user.zoo ?? {})) {
    const id = originalKeys.get(key);
    if (id && quantity(value)) imported[id] = true;
  }
  const plan = planTeam(user.battleTeam ?? [], imported, key => originalKeys.get(key));
  const candidates = new Map();
  for (const slot of plan.duplicates) {
    if (!state.team?.includes(slot.id) || !state.owned?.[slot.id] ||
        plan.unresolved.some(row => row.key === slot.key)) continue;
    if (!candidates.has(slot.key)) candidates.set(slot.key, []);
    candidates.get(slot.key).push(slot);
  }
  for (const [key, slots] of candidates) {
    const rows = quarantine.filter(row => row.area === 'battleTeam' && row.key === key);
    if (rows.length !== slots.length || rows.some(row => Object.hasOwn(row, 'slot'))) {
      candidates.delete(key);
    }
  }
  return candidates;
}

// The quarantine and its repair are stored in one atomic Zoo V2 update.
function repairQuarantine(user) {
  const originalState = user.zooV2;
  const before = originalState.quarantine ?? [];
  if (!before.length) return { state: originalState, changed: false };
  const state = { ...originalState };
  const copy = key => {
    if (state[key] === originalState[key]) state[key] = { ...originalState[key] };
  };
  const stacks = new Set();
  const repairedAnimals = {};
  const unresolvedRepairs = [];
  const duplicates = [];
  const discoveredWithEvidence = new Set();
  const teamSlots = redundantTeamSlots(user, state, before);
  const { archive, resolved } = legacyEquipment(user, originalState.legacyEquipment, before);
  if (Object.keys(archive).length) state.legacyEquipment = archive;

  // Count evidence before any mutation. Each raw source key can justify at
  // most one repair per area; alias keys with distinct source records remain
  // independent. Do not let an earlier row make a duplicate appear resolved.
  const evidenceCounts = new Map();
  for (const { area, key } of before) {
    if (!['zoo', 'items', 'storedItems'].includes(area) || typeof key !== 'string') continue;
    if (!evidenceCounts.has(area)) evidenceCounts.set(area, new Map());
    const counts = evidenceCounts.get(area);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const uniqueEvidence = (area, key) => evidenceCounts.get(area)?.get(key) === 1;
  const matchingString = (record, key, value) => typeof value === 'string' &&
    quantity(value) !== null && Object.hasOwn(record ?? {}, key) && record[key] === value;
  const equippedOccurrences = new Map();
  for (const key of user.items ?? []) equippedOccurrences.set(key, (equippedOccurrences.get(key) ?? 0) + 1);
  const settledEquipment = new Set([
    ...Object.keys(originalState.equipment ?? {}),
    ...Object.values(originalState.equipped ?? {}).map(item => item?.code),
  ]);
  const unexplainedWorm = Object.hasOwn(originalState.owned ?? {}, 'worm') ||
    Object.hasOwn(originalState.discoveries ?? {}, 'worm');
  state.quarantine = before.filter((entry, index) => {
    const { area, key, value } = entry;
    if (resolved.has(index)) return false;
    if (['items', 'storedItems', 'itemUses'].includes(area) && isLegacyEquipment(key)) return true;
    const id = migrationAnimal(key);
    if (area === 'discovery' && verifiedAliases.has(key)) {
      // Historical entries have no value. A stored discovery record can also
      // carry provenance. Preserve unfamiliar payloads for review.
      if (value != null && (typeof value !== 'object' || typeof value.source !== 'string' ||
          !(value.at === null || (value.at instanceof Date && Number.isFinite(+value.at))))) return true;
      if (value != null) {
        if (originalState.discoveries?.[id] != null || discoveredWithEvidence.has(id)) {
          return !isDeepStrictEqual(state.discoveries[id], value);
        }
        copy('discoveries');
        state.discoveries[id] = { ...value };
        discoveredWithEvidence.add(id);
      } else if (state.discoveries?.[id] == null) {
        copy('discoveries');
        discover(state, id);
      }
      return false;
    }
    if (area === 'battleTeam' && teamSlots.has(key)) {
      const { slot, id: animal } = teamSlots.get(key).shift();
      duplicates.push({ slot, id: animal });
      return false;
    }
    if (area === 'zoo' && id) {
      const count = migrationQuantity(key, value);
      const worm = verifiedAliases.has(key);
      // Worm's verified aliases may have numeric source values. For the older
      // generic numeric-string repair, require the actual original string,
      // not a number that the historical importer could already have credited.
      const proven = worm
        ? !unexplainedWorm && Object.hasOwn(user.zoo ?? {}, key) &&
          migrationQuantity(key, user.zoo[key]) === count
        : matchingString(user.zoo, key, value);
      if (!count || !uniqueEvidence(area, key) || !proven) {
        unresolvedRepairs.push({ area, id, reason: !count ? 'invalid-quantity' :
          worm ? 'unproven-worm-ownership' : 'unproven-animal-ownership' });
        return true;
      }
      copy('owned');
      if (state.discoveries?.[id] == null) copy('discoveries');
      restoreInventory(state, key, value);
      repairedAnimals[id] = safeAdd(repairedAnimals[id] ?? 0, count);
      return false;
    }
    const item = ['storedItems', 'items'].includes(area) && typeof key === 'string' && findItemById(key);
    if (!item) return true;
    // Stored quantities and equipped uses are different source records. An
    // itemUses entry alone is not ownership, and repeated equipped IDs have
    // no unambiguous slot provenance in the old quarantine format.
    const proven = area === 'storedItems'
      ? matchingString(user.storedItems, key, value)
      : equippedOccurrences.get(key) === 1 && matchingString(user.itemUses, key, value);
    if (!uniqueEvidence(area, key) || !proven || settledEquipment.has(item.code)) {
      unresolvedRepairs.push({ area, id: item.code, reason: 'unproven-equipment-ownership' });
      return true;
    }
    copy('equipment');
    if (!stacks.has(item.code)) {
      state.equipment[item.code] = { ...state.equipment[item.code] };
      stacks.add(item.code);
    }
    if (area === 'items') storeEquipment(state, item.code, quantity(value));
    else storeEquipment(state, item.code, item.maxUses, quantity(value));
    return false;
  });
  if (duplicates.length) state.migrationDuplicateSlots = [...(state.migrationDuplicateSlots ?? []), ...duplicates];
  const changed = state.quarantine.length !== before.length || state.legacyEquipment !== originalState.legacyEquipment;
  return { state: changed ? state : originalState, changed, repairedAnimals, unresolvedRepairs };
}

function summarizeState(state) {
  let zooCount = 0;
  let zooValue = 0;
  for (const [id, count] of Object.entries(state.owned ?? {})) {
    zooCount = safeAdd(zooCount, count);
    zooValue = safeAdd(zooValue, safeProduct(count, byId[id].price));
  }
  const collectedCount = Object.keys(state.discoveries ?? {}).filter(id => byId[id]?.kind === 'active').length;
  return { zooCount, zooValue, collectedCount };
}

function migrateUser(user) {
  if (user.zooV2?.version === VERSION) return repairQuarantine(user);
  if (user.zooV2 != null) throw new Error('Unknown Zoo schema version');
  const state = newState(false);
  const quarantine = (area, key, value) => state.quarantine.push({ area, key, value });
  const { archive } = legacyEquipment(user);
  if (Object.keys(archive).length) state.legacyEquipment = archive;

  for (const [key, amount] of Object.entries(user.zoo ?? {})) {
    if (!restoreInventory(state, key, amount)) quarantine('zoo', key, amount);
  }
  for (const key of user.collectedAnimals ?? []) {
    const id = migrationAnimal(key);
    if (id) discover(state, id);
    else quarantine('discovery', typeof key === 'string' ? key : null, typeof key === 'string' ? undefined : key);
  }

  for (const [key, amount] of Object.entries(user.storedItems ?? {})) {
    if (isLegacyEquipment(key)) {
      if (!archive[key]?.stored) quarantine('storedItems', key, amount);
      continue;
    }
    const item = findItemById(key);
    const count = quantity(amount);
    if (!item || !count) quarantine('storedItems', key, amount);
    else storeEquipment(state, item.code, item.maxUses, count);
  }
  for (const key of user.items ?? []) {
    if (isLegacyEquipment(key)) continue;
    const item = findItemById(key);
    const uses = user.itemUses?.[key] ?? item?.maxUses;
    const durability = quantity(uses);
    if (!item || !durability) {
      quarantine('items', key, uses);
      continue;
    }
    const type = equipment[item.code].type;
    if (state.equipped[type]) storeEquipment(state, item.code, durability);
    else state.equipped[type] = { code: item.code, durability };
  }
  for (const [key, value] of Object.entries(user.itemUses ?? {})) {
    if (!user.items?.includes(key) || archive[key]?.equipped?.durability.status === 'unresolved') quarantine('itemUses', key, value);
  }

  const { team, duplicates, unresolved } = planTeam(user.battleTeam ?? [], state.owned, migrationAnimal);
  state.team = team;
  state.quarantine.push(...unresolved);
  if (duplicates.length) state.migrationDuplicateSlots = duplicates.map(({ slot, id }) => ({ slot, id }));

  state.huntsSinceVerification = user.amvLocked ? 100 : Math.min(99, quantity(user.huntCount) ?? 0);
  return { state, changed: true };
}

function auditUser(user, state, { repairedAnimals = {}, unresolvedRepairs = [] } = {}) {
  const total = entries => Object.values(entries ?? {}).map(quantity).filter(Boolean).reduce(safeAdd, 0);
  const bySpecies = rows => {
    const counts = new Map();
    for (const [key, value] of rows) {
      const id = migrationAnimal(key) ?? 'unmapped';
      const count = quantity(value);
      if (count) counts.set(id, safeAdd(counts.get(id) ?? 0, count));
    }
    return Object.fromEntries(counts);
  };
  const gearIds = new Set([...Object.keys(user.storedItems ?? {}), ...(user.items ?? []),
    ...Object.keys(user.itemUses ?? {}), ...Object.keys(state.legacyEquipment ?? {})].filter(isLegacyEquipment));
  return {
    userId: user.userId,
    before: {
      balance: user.balance, level: user.level, exp: user.exp, battleLevel: user.battleLevel, battleExp: user.battleExp,
      animals: total(user.zoo), discoveryKeys: user.collectedAnimals?.length ?? 0,
      equipped: user.items?.length ?? 0, stored: total(user.storedItems), team: user.battleTeam ?? [],
    },
    after: {
      balance: user.balance, level: user.level, exp: user.exp, battleLevel: user.battleLevel, battleExp: user.battleExp,
      animals: total(state.owned), discoveries: Object.keys(state.discoveries ?? {}).length,
      activeDiscoveries: Object.keys(state.discoveries ?? {}).filter(id => byId[id]?.kind === 'active').length,
      equipped: Object.keys(state.equipped ?? {}).length,
      stored: Object.values(state.equipment ?? {}).map(total).reduce(safeAdd, 0), team: state.team,
      valuation: summarizeState(state), quarantined: state.quarantine, historicalHuntsKnown: state.historicalHuntsKnown,
    },
    migration: {
      originalAnimals: bySpecies(Object.entries(user.zoo ?? {})),
      activeAnimals: { ...state.owned },
      unresolvedAnimals: bySpecies((state.quarantine ?? []).filter(row => row.area === 'zoo').map(row => [row.key, row.value])),
      repairedAnimals, unresolvedRepairs,
      legacyEquipment: Object.fromEntries([...gearIds].map(id => {
        const row = state.legacyEquipment?.[id];
        const originalEquipped = (user.items ?? []).filter(item => item === id).length;
        const hasUses = Object.hasOwn(user.itemUses ?? {}, id);
        const uses = row?.equipped?.durability;
        return [id, {
          originalStoredQuantity: recordedInteger(user.storedItems?.[id]), originalEquipped,
          historicalMaxUses: row?.historicalMaxUses, status: row?.status ?? 'unresolved',
          storedQuantity: row?.stored?.quantity ?? 0, equippedOccurrences: row?.equipped?.slots.length ?? 0,
          durability: uses ? { status: uses.status, source: uses.source, remaining: uses.remaining } :
            { status: hasUses ? originalEquipped ? 'unresolved' : 'orphaned' : 'missing' },
        }];
      })),
      duplicateTeamSlots: state.migrationDuplicateSlots ?? [],
      canonicalDiscoveries: Object.keys(state.discoveries ?? {}),
      claimedRewards: state.claimed?.length ?? 0,
    },
  };
}

module.exports = { VERSION, enabled, newState, storeEquipment, migrateUser, auditUser, summarizeState, migrationAnimal };
