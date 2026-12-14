'use strict';

const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const original = require('../animals');
const skills = require('./skills');
const { config, freeze } = require('./config');

const originalById = Object.fromEntries(original.map(animal => [animal.id, animal]));
const rankOrder = config.ranks.map(rank => rank.id);
const rankById = Object.fromEntries(config.ranks.map(rank => [rank.id, rank]));
const fallback = { A: '🐾', T: '🐢', S: '🪽', H: '🕊️', B: '🐾' };
const newEmoji = {
  fly:'🪰', mosquito:'🦟', grasshopper:'🦗', cricket:'🦗', worm:'🪱', ladybug:'🐞', caterpillar:'🐛',
  moth:'🦋', dragonfly:'🦋', cockroach:'🪳', firefly:'🪲', slug:'🐌', centipede:'🐛', millipede:'🐛',
  sparrow:'🐦', pigeon:'🐦', goldfish:'🐠', shrimp:'🦐', crab:'🦀', clam:'🐚', cow:'🐄', horse:'🐎',
  donkey:'🫏', goose:'🪿', turkey:'🦃', ferret:'🦦', guineapig:'🐹', parrot:'🦜', chameleon:'🦎', iguana:'🦎',
  mole:'🐭', rat:'🐀', raccoondog:'🦝', koifish:'🐟', hermitcrab:'🐚', lynx:'🐈', badger:'🦡', jackal:'🐺',
  coyote:'🐺', mongoose:'🦦', meerkat:'🐾', flamingo:'🦩', pelican:'🐦', armadillo:'🐾', redpanda:'🐾',
  capybara:'🐾', sloth:'🦥', alpaca:'🦙', llama:'🦙', tapir:'🐾', anteater:'🐾', ostrich:'🐦', axolotl:'🦎',
  cheetah:'🐆', jaguar:'🐆', hyena:'🐾', komododragon:'🦎', mantaray:'🐟', orca:'🐋', giantsquid:'🦑',
  solarwhale:'🐋', voiddragon:'🐉', eternalfox:'🦊', genesisphoenix:'🔥', eclipselion:'🦁',
  chronosturtle:'🐢', astralleviathan:'🐋', phantomwolf:'🐺', aurorastag:'🦌', tempesteagle:'🦅',
  infinityserpent:'🐍',
};

function skill(raw) {
  const [code, name] = raw.split(':');
  return { code, name };
}

let section;
const species = [];
for (const line of readFileSync(join(__dirname, 'species.txt'), 'utf8').trim().split(/\r?\n/)) {
  if (line.startsWith('[')) {
    section = line.slice(1, -1);
    if (!rankOrder.includes(section) && !['Legacy', 'UNQ'].includes(section)) throw new Error('Unknown catalog section');
    continue;
  }
  const fields = line.split('|');
  if (fields.length !== 7) throw new Error(`Invalid catalog row: ${line}`);
  const [id, name, role, stats, active, passive, tail] = fields;
  const [hp, atk, def, spd] = stats.split(',').map(Number);
  const kind = section === 'Legacy' ? 'legacy' : section === 'UNQ' ? 'unique' : 'active';
  const old = originalById[id];
  const rank = kind === 'legacy' ? tail : section;
  species.push({
    id, name, nameMm: old?.name.split(' (')[0], role, rank, kind, hp, atk, def, spd,
    zone: kind === 'active' ? tail : null, supply: kind === 'unique' ? Number(tail) : null,
    price: kind === 'legacy' ? old?.price : rankById[rank]?.price,
    emoji: old?.emoji ?? newEmoji[id] ?? fallback[role], active: skill(active), passive: skill(passive),
  });
}

const byId = Object.fromEntries(species.map(animal => [animal.id, animal]));
const active = species.filter(animal => animal.kind === 'active');
const unique = species.filter(animal => animal.kind === 'unique');
const legacy = species.filter(animal => animal.kind === 'legacy');
const byRank = Object.fromEntries(rankOrder.map(rank => [rank, active.filter(animal => animal.rank === rank)]));
const byZone = Object.fromEntries(config.zones.map(zone => [zone.id, active.filter(animal => animal.zone === zone.id)]));
const roles = { A: 30, T: 42, S: 32, H: 36, B: 30 };

function validateCatalog() {
  const names = species.flatMap(animal => [animal.active.name, animal.passive.name]);
  if (species.length !== 170 || Object.keys(byId).length !== 170 || names.length !== 340 ||
      new Set(names).size !== 340 || active.length !== 150 || unique.length !== 10 || legacy.length !== 10 ||
      original.some(animal => !Object.hasOwn(byId, animal.id))) throw new Error('Invalid catalog totals or missing V1 IDs');
  for (const [role, count] of Object.entries(roles)) {
    if (species.filter(animal => animal.role === role).length !== count) throw new Error(`Role count: ${role}`);
  }
  for (const { id, count } of config.ranks) {
    if (byRank[id].length !== count) throw new Error(`Rank count: ${id}`);
  }
  for (const animal of species) {
    const { id, name, role, hp, atk, def, spd } = animal;
    const passive = animal.kind === 'unique' ? /^U(?:[1-9]|10)$/ : /^P[1-9]$/;
    if (!/^[a-z][a-z0-9]*$/.test(id) || !name || !Object.hasOwn(roles, role) ||
        [hp, atk, def, spd].some(n => !Number.isSafeInteger(n) || n < 1) ||
        !/^A(?:[1-9]|1[0-2])$/.test(animal.active.code) || !passive.test(animal.passive.code) ||
        !animal.active.name || !animal.passive.name ||
        !Object.hasOwn(skills, animal.active.code) || !Object.hasOwn(skills, animal.passive.code) ||
        (animal.kind === 'active' && !Object.hasOwn(byZone, animal.zone)) ||
        (animal.kind === 'legacy' && (!originalById[id] || !Object.hasOwn(rankById, animal.rank)))) {
      throw new Error(`Invalid species: ${id}`);
    }
  }
  if (Object.values(byZone).some(pool => !pool.length)) throw new Error('Empty zone');
  for (const animal of unique) {
    if (config.allocations[animal.id]?.reduce((a, b) => a + b, 0) !== animal.supply) throw new Error('Unique allocation mismatch');
  }
  for (const [index, expected] of config.unique.capacity.entries()) {
    if (Object.values(config.allocations).reduce((sum, row) => sum + row[index], 0) !== expected) throw new Error('Unique method allocation mismatch');
  }
}

validateCatalog();
module.exports = freeze({ species, active, unique, legacy, byId, byZone, byRank, rankOrder, roles });
