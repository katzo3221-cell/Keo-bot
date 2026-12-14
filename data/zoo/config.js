'use strict';

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

const ranks = [
  ['C', 30, 45, 5, 0, 5000], ['U', 25, 25, 15, 0, 10000],
  ['R', 20, 14, 40, 0.25, 20000], ['SR', 18, 8, 100, 0.4, 35000],
  ['E', 15, 4.5, 250, 0.6, 50000], ['UE', 12, 2.5, 600, 0.8, 75000],
  ['L', 10, 0.75, 2000, 1, 150000], ['M', 8, 0.2, 6000, 1, 250000],
  ['DV', 7, 0.045, 20000, 0, 500000], ['CL', 5, 0.005, 100000, 0, 1000000],
].map(([id, count, weight, price, sensitivity, reward]) => ({ id, count, weight, price, sensitivity, reward }));

const zones = [
  ['Whispering Forest', 1, 0, 10000], ['Golden Savannah', 2, 10, 15000],
  ['Emerald Jungle', 3, 20, 20000], ['Frozen Mountains', 4, 25, 30000],
  ['Silent Ocean', 5, 30, 40000], ['Crimson Desert', 7, 40, 50000],
  ['Forgotten Ruins', 9, 45, 75000], ['Shadow Valley', 11, 50, 100000],
  ['Divine Sanctuary', 13, 55, 500000], ['Astral Realm', 15, 60, 1000000],
].map(([name, level, discoveries, reward], index) => ({
  id: String(index + 1).padStart(2, '0'), name, level, discoveries, reward,
}));

const equipment = [
  ['clover', [20,35,50,75,100,150,200], [100,250,600], [5,10,20,30,45,65,100]],
  ['net', [20,40,50,75,100,150,200], [1500,2800,7500], [1,1,2,2,3,3,4]],
  ['crystal', [20,35,50,75,100,150,200], [700,2200,4500], [
    [50,50,0,0,0,0], [25,60,15,0,0,0], [10,55,30,5,0,0], [5,35,45,15,0,0],
    [0,20,45,30,5,0], [0,10,30,40,18,2], [0,0,15,35,35,15],
  ]],
].flatMap(([type, durability, prices, bonuses], slot) => bonuses.map((bonus, index) => ({
  code: `0${slot + 1}${index + 1}`, type, rank: index + 1, durability: durability[index],
  price: prices[index] ?? null, bonus,
})));

const allocations = {
  voiddragon: [1,0,0,0,0], eternalfox: [0,1,1,0,0], genesisphoenix: [1,0,0,1,0],
  eclipselion: [1,1,0,1,0], chronosturtle: [2,1,1,0,1], astralleviathan: [2,1,1,1,0],
  phantomwolf: [2,1,1,1,0], aurorastag: [3,2,1,0,1], tempesteagle: [4,2,2,1,1],
  infinityserpent: [4,3,3,0,0],
};

function validateWeights(weights, total) {
  if (!weights.length || weights.some(weight => !Number.isFinite(weight) || weight < 0) ||
      Math.abs(weights.reduce((a, b) => a + b, 0) - total) > 1e-8 || total <= 0) {
    throw new RangeError('Invalid Zoo probability distribution');
  }
}

const config = freeze({
  ranks, zones, equipment, allocations,
  roleStats: { A: [15,95,5], T: [5,95,2], S: [12,96,12], H: [5,98,5], B: [10,95,5] },
  milestones: [
    [10,1000,'Beginner Collector'], [30,5000,'Animal Explorer'], [50,10000,'Wildlife Expert'],
    [75,25000,'Zoo Master'], [100,50000,'Grand Collector'], [125,100000,'Legendary Collector'],
    [150,250000,'Ultimate Collector'],
  ],
  pity: { L: [250,500], M: [1000,2000], DV: [5000,10000] },
  hunt: { cost: 10, cooldown: 6000, maxCatches: 10, exp: 10, amv: 100, equipmentChance: 0.15,
    dropCap: 5, dropRanks: [40,28,18,8,4,1.5,0.5], uniqueChance: 0.00001 },
  crate: { weights: [40,30,20,10], coins: [1000,4000], exp: [80,200], equipmentRanks: [60,25,12,3], bulkLimit: 10 },
  trade: {
    level: 5, ageMs: 3 * 86400000, hunts: 100,
    tax: { direct: 2, market: 5, auction: 8 },
    listings: 10, listingMs: 86400000, auctions: 3,
    auctionHours: [1,6,12,24], increase: 5, snipingMs: 120000, extensionMs: 1800000,
  },
  unique: { season: 1, minimumDuration: 90 * 86400000, methods: ['hunt','event','shard','tournament','achievement'],
    capacity: [20,12,10,5,3], craftCost: 1000, dayCap: 20, weekBoss: 50 },
  battle: {
    pve: { easy: [1,0.75,30,50,100], normal: [3,0.90,40,65,200], hard: [5,1,50,80,350],
      expert: [10,1.10,65,95,500], nightmare: [15,1.20,80,110,750] },
    expCap: 5000, coinCap: 30000, crateCap: 5, pveCooldown: 15000, pvpCooldown: 30000,
    sameOpponentCap: 3, initialRating: 1000, k: 32, rankedSeasonMs: 30 * 86400000,
    search: [[15000,100,0.03],[30000,150,0.05],[60000,200,0.075],[90000,250,0.10]],
    tiers: [['Silver',1000],['Gold',1200],['Platinum',1400],['Diamond',1600],['Master',1800],['Grandmaster',2000],['Champion',2200]],
    tournament: { sizes: [8,16,32], level: 10, finalBestOf: 3 },
  },
});

for (const weights of [
  ranks.map(rank => rank.weight), config.hunt.dropRanks, config.crate.weights,
  config.crate.equipmentRanks, ...equipment.filter(item => item.type === 'crystal').map(item => item.bonus),
]) validateWeights(weights, 100);

module.exports = { config, freeze, validateWeights };
