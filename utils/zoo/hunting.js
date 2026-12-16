'use strict';

const { addProfileExp, updateQuestProgress, DAILY_QUESTS_LIST } = require('../../models/User');
const { config } = require('../../data/zoo/config');
const { byId } = require('../../data/zoo/catalog');
const { getLuck } = require('../luck');
const { findItemById } = require('../../data/shopItems');
const { storeEquipment } = require('./migration');
const { playerOperation, requireZoo, receive, remove, teamReserved } = require('./store');
const { craft, eligible, mint, myanmarDay, progress } = require('./unique');
const rules = require('./rules');
const { pick } = require('./random');
const { equipment, catchCount, rollRank, speciesForRank, rollEquipment, rollCrate,
  unlockedZones, discoveredActive, collection, positiveInt, safeAdd, safeProduct } = rules;

function itemByAlias(query) {
  const code = findItemById(query)?.code;
  return code ? equipment[code] : null;
}

function equip(zoo, item, wanted) {
  const stack = zoo.equipment[item.code];
  const durability = wanted ?? Math.max(0, ...Object.keys(stack ?? {}).map(Number));
  requireZoo(stack?.[durability] > 0, 'missing-equipment');
  if (--stack[durability] === 0) delete stack[durability];
  const previous = zoo.equipped[item.type];
  if (previous) storeEquipment(zoo, previous.code, previous.durability);
  zoo.equipped[item.type] = { code: item.code, durability };
  return durability;
}

async function equipItem(action, alias, durability) {
  return playerOperation({ ...action, kind: 'equip' }, (_user, zoo) => {
    const item = itemByAlias(alias);
    requireZoo(item, 'invalid-equipment');
    return { result: { code: item.code, durability: equip(zoo, item, durability) } };
  });
}

async function buyEquipment(action, alias, qty = 1) {
  const item = itemByAlias(alias);
  requireZoo(item?.price != null, 'unavailable-equipment');
  const quantity = positiveInt(qty);
  const cost = safeProduct(item.price, quantity);
  return playerOperation({ ...action, kind: 'buy-equipment' }, (user, zoo) => {
    requireZoo(user.balance >= cost, 'insufficient-coins');
    user.balance = safeAdd(user.balance, -cost);
    storeEquipment(zoo, item.code, item.durability, quantity);
    return { result: { code: item.code, cost, quantity }, burnedCoins: cost };
  });
}

async function hunt(action) {
  return playerOperation({ ...action, kind: 'hunt' }, async (user, zoo, context) => {
    const { rng, at, session } = context;
    requireZoo(!user.amvLocked && zoo.huntsSinceVerification < config.hunt.amv, 'verification-required');
    requireZoo(+at >= zoo.nextHuntAt, 'hunt-cooldown');
    requireZoo(user.balance >= config.hunt.cost, 'insufficient-coins');

    if (!zoneUnlocked(user, zoo, zoo.zone)) zoo.zone = '01';
    const encounterEligible = eligible(user, zoo);
    const used = Object.entries(zoo.equipped);
    const clover = equipment[zoo.equipped.clover?.code]?.bonus ?? 0;
    const qty = catchCount(equipment[zoo.equipped.net?.code], equipment[zoo.equipped.crystal?.code], rng);
    const social = context.socialLuck ?? (await getLuck(user.userId, session, { expiring: true, at })).effect;
    user.balance = safeAdd(user.balance, -config.hunt.cost);
    const discovered = [];
    const caught = [];
    for (let i = 0; i < qty; i++) {
      const rank = rollRank(zoo.pity, { clover: clover / 100, social }, rng);
      const animal = speciesForRank(rank, zoo.zone, zoo.targets[zoo.zone], rng);
      caught.push(animal.id);
      if (receive(zoo, animal.id, 1, 'hunt', at)) discovered.push(animal.id);
    }

    const warnings = [];
    for (const [type, item] of used) {
      item.durability--;
      if ([0, 3].includes(item.durability)) warnings.push({ ...item });
      if (item.durability === 0) delete zoo.equipped[type];
    }
    const day = myanmarDay(at);
    if (user.dailyHuntItemDate !== day) {
      user.dailyHuntItemDate = day;
      user.dailyHuntItemCount = 0;
    }
    let drop = null;
    if (user.dailyHuntItemCount < config.hunt.dropCap && rng() < config.hunt.equipmentChance) {
      const item = rollEquipment(config.hunt.dropRanks, 1, rng);
      storeEquipment(zoo, item.code, item.durability);
      user.dailyHuntItemCount++;
      drop = item.code;
    }

    const unique = encounterEligible && rng() < config.hunt.uniqueChance
      ? await mint(user, zoo, context, 'hunt', action.id)
      : null;
    zoo.totalHunts = safeAdd(zoo.totalHunts, 1);
    zoo.totalAnimalRolls = safeAdd(zoo.totalAnimalRolls, caught.length);
    zoo.huntsSinceVerification++;
    zoo.nextHuntAt = +at + config.hunt.cooldown;
    user.amvLocked = zoo.huntsSinceVerification >= config.hunt.amv;
    const questBefore = user.dailyQuestDate === myanmarDay(at) ? user.dailyQuests?.hunt ?? 0 : 0;
    updateQuestProgress(user, 'hunt', 1, at);
    const huntQuest = DAILY_QUESTS_LIST.find(quest => quest.id === 'hunt');
    const questComplete = questBefore < huntQuest.target && user.dailyQuests.hunt >= huntQuest.target;
    if (encounterEligible || !require('./finalRules').finalEnabled()) progress(zoo, at, 'hunts');
    if (encounterEligible) await require('./uniqueActivities').eventActivity(user, context, 'hunts');
    const balance = user.balance;
    const { levelUpText } = addProfileExp(user, config.hunt.exp, at);
    return {
      result: { caught, discovered, warnings, drop, unique, levelUpText, questComplete, verification: user.amvLocked },
      mintedCoins: user.balance - balance, burnedCoins: config.hunt.cost,
    };
  });
}

async function verify(action, expectedCount) {
  return playerOperation({ ...action, kind: 'hunt-verification' }, (user, zoo) => {
    requireZoo(user.amvLocked && zoo.totalHunts === expectedCount, 'verification-expired');
    user.amvLocked = false;
    zoo.huntsSinceVerification = 0;
    return { result: { verified: true } };
  });
}

async function travel(action, destination) {
  return playerOperation({ ...action, kind: 'travel' }, (user, zoo, { rng }) => {
    const available = unlockedZones(user.level, discoveredActive(zoo).length);
    const next = destination === 'random' ? available.filter(zone => zone.id !== zoo.zone) : available.filter(zone => zone.id === destination);
    requireZoo(next.length, 'zone-locked');
    const zone = pick(next, rng).id;
    const cost = zoo.zone === zone ? 0 : 100;
    requireZoo(user.balance >= cost, 'insufficient-coins');
    user.balance = safeAdd(user.balance, -cost);
    zoo.zone = zone;
    return { result: { zone, cost }, burnedCoins: cost };
  });
}

function zoneUnlocked(user, zoo, id) {
  return unlockedZones(user.level, discoveredActive(zoo).length).some(zone => zone.id === id);
}

async function selectTarget(action, id) {
  return playerOperation({ ...action, kind: 'target' }, (user, zoo) => {
    requireZoo(['09', '10'].includes(zoo.zone) && zoneUnlocked(user, zoo, zoo.zone), 'target-zone');
    if (id === 'off') delete zoo.targets[zoo.zone];
    else {
      const animal = Object.hasOwn(byId, id) && byId[id];
      requireZoo(animal?.zone === zoo.zone && animal.kind === 'active', 'invalid-species');
      zoo.targets[zoo.zone] = id;
    }
    return { result: { target: zoo.targets[zoo.zone] ?? null } };
  });
}

async function openCrates(action, count) {
  const request = count === 'all' ? null : positiveInt(count);
  requireZoo(request === null || request <= config.crate.bulkLimit, 'crate-limit');
  return playerOperation({ ...action, kind: 'open-crates' }, (user, zoo, { rng, at }) => {
    const quantity = request ?? Math.min(user.boxes, config.crate.bulkLimit);
    requireZoo(quantity > 0 && user.boxes >= quantity, 'insufficient-crates');
    user.boxes = safeAdd(user.boxes, -quantity);
    const before = user.balance;
    const result = { quantity, coins: 0, exp: 0, animals: [], items: [], discoveries: [] };
    for (let i = 0; i < quantity; i++) {
      const reward = rollCrate(rng);
      if (reward.coins) result.coins += reward.coins;
      if (reward.exp) result.exp += reward.exp;
      if (reward.item) {
        storeEquipment(zoo, reward.item.code, reward.item.durability);
        result.items.push(reward.item.code);
      }
      if (reward.animal) {
        if (receive(zoo, reward.animal.id, 1, 'crate', at)) result.discoveries.push(reward.animal.id);
        result.animals.push(reward.animal.id);
      }
    }
    user.balance = safeAdd(user.balance, result.coins);
    if (result.exp) {
      const exp = addProfileExp(user, result.exp, at);
      result.exp = exp.addedExp;
      result.levelUpText = exp.levelUpText;
    }
    return { result, mintedCoins: user.balance - before };
  });
}

async function claimCollection(action, reward) {
  return playerOperation({ ...action, kind: 'claim-collection' }, (user, zoo) => {
    const rewards = collection(zoo).rewards.filter(entry => entry.earned && !entry.claimed &&
      (reward === 'all' || entry.id.toLowerCase() === reward?.toLowerCase()));
    requireZoo(rewards.length, 'no-rewards');
    const coins = rewards.reduce((sum, entry) => safeAdd(sum, entry.coins), 0);
    zoo.claimed.push(...rewards.map(entry => entry.id));
    user.balance = safeAdd(user.balance, coins);
    return { result: { rewards: rewards.map(entry => entry.id), coins }, mintedCoins: coins };
  });
}

async function changeLock(action, id, count) {
  return playerOperation({ ...action, kind: 'animal-lock' }, (_user, zoo) => {
    requireZoo(Object.hasOwn(byId, id) && byId[id].kind !== 'unique' && (zoo.owned[id] ?? 0) > 0, 'invalid-species');
    requireZoo(Number.isSafeInteger(count) && count >= 0 && count <= zoo.owned[id], 'protected-quantity');
    if (count) zoo.locks[id] = count;
    else delete zoo.locks[id];
    return { result: { id, quantity: count } };
  });
}

async function sellSettings(action, keepOne) {
  return playerOperation({ ...action, kind: 'sell-settings' }, (_user, zoo) => {
    zoo.keepOne = keepOne;
    return { result: { keepOne } };
  });
}

async function sell(action, { id, count, rank, smart = false, confirmed = false, legacyConfirmed = false }) {
  return playerOperation({ ...action, kind: 'npc-sale' }, (user, zoo, { at }) => {
    const sales = [];
    let coins = 0;
    if (rank) requireZoo(smart && ['C', 'U', 'R', 'SR', 'E', 'UE'].includes(rank), 'protected-bulk-rank');
    const ids = smart ? Object.keys(zoo.owned).filter(id => !rank || byId[id]?.rank === rank) : [id];
    for (const animalId of ids) {
      const animal = Object.hasOwn(byId, animalId) && byId[animalId];
      requireZoo(animal && animal.kind !== 'unique', 'invalid-species');
      if (smart && (animal.kind === 'legacy' || ['L', 'M', 'DV', 'CL'].includes(animal.rank))) continue;
      requireZoo(animal.kind !== 'legacy' || legacyConfirmed, 'legacy-confirmation');
      const reserved = Math.max(zoo.locks[animalId] ?? 0, teamReserved(zoo, animalId, at) ? 1 : 0);
      const keep = smart || !confirmed ? 1 : 0;
      const available = (zoo.owned[animalId] ?? 0) - Math.max(reserved, keep);
      if (smart && available <= 0) continue;
      const quantity = smart ? available : count === 'all'
        ? Math.max(0, (zoo.owned[animalId] ?? 0) - Math.max(reserved, zoo.keepOne && !confirmed ? 1 : 0))
        : positiveInt(count);
      if (!quantity) continue;
      requireZoo(animal.kind !== 'legacy' || quantity === 1, 'legacy-single-sale');
      requireZoo(smart || confirmed || quantity <= available || quantity > (zoo.owned[animalId] ?? 0) - reserved,
        'sale-confirmation');
      remove(zoo, animalId, quantity, keep, at);
      sales.push({ id: animalId, quantity });
      coins = safeAdd(coins, safeProduct(quantity, animal.price));
    }
    requireZoo(sales.length, 'nothing-to-sell');
    user.balance = safeAdd(user.balance, coins);
    return { result: { sales, coins }, mintedCoins: coins };
  });
}

module.exports = { hunt, verify, equipItem, buyEquipment, equip, travel, selectTarget, openCrates,
  claimCollection, changeLock, sellSettings, sell, craft, itemByAlias };
