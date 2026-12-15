'use strict';

const original = require('../../data/animals');
const { findItemById } = require('../../data/shopItems');
const { byId } = require('../../data/zoo/catalog');
const { equipment, safeAdd, safeProduct } = require('./rules');

const VERSION = 2;
const originalKeys = new Map(original.flatMap(animal => [[animal.name, animal.id], [animal.id, animal.id]]));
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

function restoreInventory(state, key, amount) {
  const id = originalKeys.get(key);
  const count = quantity(amount);
  if (!id || !count) return false;
  state.owned[id] = safeAdd(state.owned[id] ?? 0, count);
  discover(state, id);
  return true;
}

// Repair only previously quarantined, unambiguous quantities. This never
// reimports the V1 snapshot over inventory already settled through Zoo V2.
function repairQuarantine(originalState) {
  const state = {
    ...originalState, owned: { ...originalState.owned }, discoveries: { ...originalState.discoveries },
    equipment: Object.fromEntries(Object.entries(originalState.equipment ?? {}).map(([code, stack]) => [code, { ...stack }])),
  };
  const before = state.quarantine ?? [];
  state.quarantine = before.filter(entry => {
    if (typeof entry.value !== 'string' || !quantity(entry.value)) return true;
    if (entry.area === 'zoo') return !restoreInventory(state, entry.key, entry.value);
    const item = ['storedItems', 'items'].includes(entry.area) && findItemById(entry.key);
    if (!item) return true;
    if (entry.area === 'items') storeEquipment(state, item.code, quantity(entry.value));
    else storeEquipment(state, item.code, item.maxUses, quantity(entry.value));
    return false;
  });
  return state.quarantine.length === before.length
    ? { state: originalState, changed: false } : { state, changed: true };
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
  if (user.zooV2?.version === VERSION) return repairQuarantine(user.zooV2);
  if (user.zooV2 != null) throw new Error('Unknown Zoo schema version');
  const state = newState(false);
  const quarantine = (area, key, value) => state.quarantine.push({ area, key, value });

  for (const [key, amount] of Object.entries(user.zoo ?? {})) {
    if (!restoreInventory(state, key, amount)) quarantine('zoo', key, amount);
  }
  for (const key of user.collectedAnimals ?? []) {
    const id = originalKeys.get(key);
    if (id) discover(state, id);
    else quarantine('discovery', String(key));
  }

  for (const [key, amount] of Object.entries(user.storedItems ?? {})) {
    const item = findItemById(key);
    const count = quantity(amount);
    if (!item || !count) quarantine('storedItems', key, amount);
    else storeEquipment(state, item.code, item.maxUses, count);
  }
  for (const key of user.items ?? []) {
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
    if (!user.items?.includes(key)) quarantine('itemUses', key, value);
  }

  for (const raw of user.battleTeam ?? []) {
    const id = originalKeys.get(raw);
    if (id && state.owned[id] && !state.team.includes(id) && state.team.length < 3) state.team.push(id);
    else quarantine('battleTeam', String(raw));
  }

  state.huntsSinceVerification = user.amvLocked ? 100 : Math.min(99, quantity(user.huntCount) ?? 0);
  return { state, changed: true };
}

function auditUser(user, state) {
  const total = entries => Object.values(entries ?? {}).map(quantity).filter(Boolean).reduce(safeAdd, 0);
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
  };
}

module.exports = { VERSION, enabled, newState, storeEquipment, migrateUser, auditUser, summarizeState };
