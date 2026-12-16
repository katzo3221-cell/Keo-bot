'use strict';

const { config, validateWeights } = require('../../data/zoo/config');
const catalog = require('../../data/zoo/catalog');
const { weighted, pick, integer } = require('./random');

const rankIndex = rank => catalog.rankOrder.indexOf(rank);
const baseWeights = config.ranks.map(rank => rank.weight);

function rankWeights({ clover = 0, social = 0, pity = {} } = {}) {
  if (!Number.isFinite(clover) || clover < 0 || clover > 1 ||
      !Number.isFinite(social) || Math.abs(social) > 0.1) throw new RangeError('Invalid Zoo luck');
  const weights = config.ranks.map(({ id, weight, sensitivity }, index) => {
    let adjusted = index >= 2 && index <= 7 ? weight * (1 + clover * sensitivity) * (1 + social) : weight;
    if (Object.hasOwn(config.pity, id)) {
      const [soft, hard] = config.pity[id];
      const count = pity[id] ?? 0;
      if (!Number.isSafeInteger(count) || count < 0) throw new RangeError('Invalid Zoo pity counter');
      const rollNumber = count + 1;
      adjusted *= Math.min(3, 1 + 2 * Math.max(0, (rollNumber - soft) / (hard - soft)));
    }
    return adjusted;
  });
  const difference = weights.reduce((sum, weight) => sum + weight, 0) - 100;
  weights[0] -= difference * 45 / 70;
  weights[1] -= difference * 25 / 70;
  validateWeights(weights, 100);
  return weights;
}

function rollRank(pity, luck, rng) {
  const natural = weighted(rankWeights({ ...luck, pity }), rng);
  let index = natural;
  for (const rank of ['DV', 'M', 'L']) {
    if ((pity[rank] ?? 0) + 1 >= config.pity[rank][1]) {
      index = Math.max(rankIndex(rank), natural);
      break;
    }
  }
  for (const rank of Object.keys(config.pity)) {
    pity[rank] = index >= rankIndex(rank) ? 0 : (pity[rank] ?? 0) + 1;
  }
  return catalog.rankOrder[index];
}

const rankPools = Object.fromEntries(config.zones.map(({ id }) => [id, Object.fromEntries(catalog.rankOrder.map(rank => [rank,
  { global: catalog.byRank[rank], local: catalog.byZone[id].filter(animal => animal.rank === rank) }]))]));

function rankPool(rank, zone) {
  return rankPools[zone]?.[rank] ?? { global: catalog.byRank[rank], local: [] };
}

function speciesForRank(rank, zone, target, rng) {
  const { global, local } = rankPool(rank, zone);
  const eligibleTarget = (rank === 'DV' && zone === '09') || (rank === 'CL' && zone === '10');
  if (eligibleTarget && global.some(animal => animal.id === target)) {
    return global[weighted(global.map(animal => animal.id === target ? 40 : 60 / (global.length - 1)), rng)];
  }
  return pick(local.length && rng() < 0.6 ? local : global, rng);
}

function speciesProbability(animal, zone, target) {
  if (animal.kind !== 'active') return 0;
  const { global, local } = rankPool(animal.rank, zone);
  if (((animal.rank === 'DV' && zone === '09') || (animal.rank === 'CL' && zone === '10')) &&
      global.some(entry => entry.id === target)) {
    return animal.id === target ? 0.4 : 0.6 / (global.length - 1);
  }
  return local.length ? 0.4 / global.length + (local.includes(animal) ? 0.6 / local.length : 0) : 1 / global.length;
}

const equipment = Object.fromEntries(config.equipment.map(item => [item.code, item]));
function catchCount(net, crystal, rng) {
  return Math.min(1 + (net?.bonus ?? 0) + (crystal ? weighted(crystal.bonus, rng) : 0), config.hunt.maxCatches);
}

function rollEquipment(weights, firstRank, rng) {
  const rank = weighted(weights, rng) + firstRank;
  const type = integer(1, 3, rng);
  return equipment[`0${type}${rank}`];
}

function rollCrate(rng) {
  switch (weighted(config.crate.weights, rng)) {
    case 0: return { coins: integer(...config.crate.coins, rng) };
    case 1: return { exp: integer(...config.crate.exp, rng) };
    case 2: return { animal: pick(catalog.byRank[catalog.rankOrder[weighted(baseWeights.slice(2), rng) + 2]], rng) };
    case 3: return { item: rollEquipment(config.crate.equipmentRanks, 4, rng) };
    default: throw new Error('Invalid crate reward');
  }
}

function discoveredActive(state) {
  return Object.keys(state.discoveries).filter(id => Object.hasOwn(catalog.byId, id) && catalog.byId[id].kind === 'active');
}

function unlockedZones(level, discoveryCount) {
  return config.zones.filter(zone => level >= zone.level && discoveryCount >= zone.discoveries);
}

function collection(state) {
  const ids = new Set(discoveredActive(state));
  const completed = pool => pool.every(({ id }) => ids.has(id));
  const milestones = config.milestones.map(([count, coins, title]) => ({
    id: `milestone-${count}`, coins, title, earned: ids.size >= count,
  }));
  const rewards = [
    ...milestones,
    ...config.ranks.map(({ id, reward }) => ({ id: `rank-${id}`, coins: reward, earned: completed(catalog.byRank[id]) })),
    ...config.zones.map(({ id, reward }) => ({ id: `zone-${id}`, coins: reward, earned: completed(catalog.byZone[id]) })),
  ];
  return { count: ids.size, title: milestones.findLast(entry => entry.earned)?.title ?? null,
    rewards: rewards.map(entry => ({ ...entry, claimed: state.claimed.includes(entry.id) })) };
}

const rankAliases = [
  ['c','com','common'], ['u','uc','uncom','uncommon'], ['r','rare'], ['sr','srare','superrare'],
  ['e','epic'], ['ue','uepic','ultraepic'], ['l','leg','legend','legendary'],
  ['m','myth','mythic','mythical'], ['d','dv','div','divine'], ['cl','cel','celestial'],
];

function parseRank(input) {
  const normalized = input.map(token => token.toLowerCase()).filter(token => token !== 'rank' && token !== 'all').join('')
    .replace(/[\s._-]+/g, '');
  const index = rankAliases.findIndex(aliases => aliases.includes(normalized));
  return catalog.rankOrder[index] ?? null;
}

function positiveInt(value) {
  if (!/^[1-9][0-9]*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) {
    throw new RangeError('Expected a positive safe integer');
  }
  return Number(value);
}

function safeAdd(a, b) {
  const sum = a + b;
  if (![a, b, sum].every(Number.isSafeInteger) || sum < 0) throw new RangeError('Unsafe Zoo quantity or balance');
  return sum;
}

function safeProduct(a, b) {
  const value = a * b;
  if (![a, b, value].every(Number.isSafeInteger) || value < 0) throw new RangeError('Unsafe Zoo product');
  return value;
}

function cumulativeTax(previous, amount, rate) {
  if (![2,5,8].includes(rate)) throw new RangeError('Invalid Zoo tax rate');
  const total = safeAdd(previous, positiveInt(amount));
  const tax = gross => (BigInt(gross) * BigInt(rate) + 99n) / 100n;
  return Number(tax(total) - tax(previous));
}

module.exports = { baseWeights, equipment, rankWeights, rollRank, speciesForRank, speciesProbability,
  catchCount, rollEquipment, rollCrate, parseRank, discoveredActive, unlockedZones, collection, positiveInt, safeAdd,
  safeProduct, cumulativeTax };
