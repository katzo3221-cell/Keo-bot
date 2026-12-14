'use strict';

const original = require('../../data/animals');
const { findItemById } = require('../../data/shopItems');
const { byId } = require('../../data/zoo/catalog');
const { equipment, safeAdd } = require('./rules');

const VERSION = 2;
const originalKeys = new Map(original.flatMap(animal => [[animal.name, animal.id], [animal.id, animal.id]]));
const enabled = () => process.env.ZOO_V2_ENABLED === '1';

function newState(historyKnown) {
  return {
    version: VERSION, owned: {}, discoveries: {}, equipment: {}, equipped: {}, quarantine: [], claimed: [],
    locks: {}, team: [], keepOne: true, zone: '01', targets: {}, pity: { L: 0, M: 0, DV: 0 },
    totalHunts: 0, totalAnimalRolls: 0, historicalHuntsKnown: historyKnown, huntsSinceVerification: 0,
    nextHuntAt: 0, shards: 0, strategy: 'Balanced',
  };
}

function storeEquipment(state, code, durability, quantity = 1) {
  const stack = state.equipment[code] ??= {};
  stack[durability] = safeAdd(stack[durability] ?? 0, quantity);
}

const count = value => Number.isSafeInteger(value) && value > 0;

function migrateUser(user) {
  if (user.zooV2?.version === VERSION) return { state: user.zooV2, changed: false };
  if (user.zooV2 != null) throw new Error('Unknown Zoo schema version');
  const state = newState(false);
  const quarantine = (area, key, value) => state.quarantine.push({ area, key, value });

  function discover(id) {
    state.discoveries[id] ??= { at: null, source: 'migration' };
  }

  for (const [key, quantity] of Object.entries(user.zoo ?? {})) {
    const id = originalKeys.get(key);
    if (!id || !count(quantity)) {
      quarantine('zoo', key, quantity);
      continue;
    }
    state.owned[id] = safeAdd(state.owned[id] ?? 0, quantity);
    discover(id);
  }
  for (const key of user.collectedAnimals ?? []) {
    const id = originalKeys.get(key);
    if (id) discover(id);
    else quarantine('discovery', String(key));
  }

  for (const [key, quantity] of Object.entries(user.storedItems ?? {})) {
    const item = findItemById(key);
    if (!item || !count(quantity)) quarantine('storedItems', key, quantity);
    else storeEquipment(state, item.code, item.maxUses, quantity);
  }
  for (const key of user.items ?? []) {
    const item = findItemById(key);
    const durability = user.itemUses?.[key] ?? item?.maxUses;
    if (!item || !count(durability)) {
      quarantine('items', key, durability);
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

  state.huntsSinceVerification = user.amvLocked ? 100 : Math.min(99, Math.max(0, user.huntCount || 0));
  return { state, changed: true };
}

function auditUser(user, state) {
  const quantity = entries => Object.values(entries ?? {}).filter(count).reduce(safeAdd, 0);
  return {
    userId: user.userId,
    before: {
      balance: user.balance, level: user.level, exp: user.exp, battleLevel: user.battleLevel, battleExp: user.battleExp,
      animals: quantity(user.zoo), discoveryKeys: user.collectedAnimals?.length ?? 0,
      equipped: user.items?.length ?? 0, stored: quantity(user.storedItems), team: user.battleTeam ?? [],
    },
    after: {
      balance: user.balance, level: user.level, exp: user.exp, battleLevel: user.battleLevel, battleExp: user.battleExp,
      animals: quantity(state.owned), discoveries: Object.keys(state.discoveries ?? {}).length,
      activeDiscoveries: Object.keys(state.discoveries ?? {}).filter(id => byId[id]?.kind === 'active').length,
      equipped: Object.keys(state.equipped ?? {}).length,
      stored: Object.values(state.equipment ?? {}).map(quantity).reduce(safeAdd, 0), team: state.team,
      quarantined: state.quarantine, historicalHuntsKnown: state.historicalHuntsKnown,
    },
  };
}

module.exports = { VERSION, enabled, newState, storeEquipment, migrateUser, auditUser };
