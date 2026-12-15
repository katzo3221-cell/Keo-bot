'use strict';

const { active, byId, species } = require('../data/zoo/catalog');
const { bossStats, simulate } = require('../utils/zoo/battle');
const { generator } = require('../utils/zoo/random');

const ids = animals => animals.map(animal => animal.id);
const pools = {
  commonMixed: ['ant', 'bee', 'frog'],
  commonTanks: ids(active.filter(animal => animal.rank === 'C' && animal.role === 'T')),
  commonSupport: ids(active.filter(animal => animal.rank === 'C' && animal.role === 'H')),
  midMixed: ids(active.filter(animal => ['R', 'SR', 'E'].includes(animal.rank))),
  highMixed: ids(active.filter(animal => ['L', 'M', 'DV', 'CL'].includes(animal.rank))),
  allRolesAndRanks: ids(species),
};
const results = [];
for (const level of [5, 10, 15, 25, 50]) {
  for (const [name, pool] of Object.entries(pools)) {
    let wins = 0;
    let timeouts = 0;
    let hp = 0;
    const teams = new Set();
    for (let index = 0; index < 1000; index++) {
      const seed = `daily-boss-expansion:${level}:${name}:${index}`;
      const rng = generator(seed);
      const team = [];
      while (team.length < 3) {
        const candidate = pool[Math.floor(rng() * pool.length)];
        if (team.includes(candidate) || byId[candidate].kind === 'unique' && team.some(id => byId[id].kind === 'unique')) continue;
        team.push(candidate);
      }
      teams.add([...team].sort().join(','));
      const strategy = ['Balanced', 'Aggressive', 'Defensive', 'Assassin', 'Counter'][index % 5];
      const player = { ids: team, level, strategy };
      const result = simulate(player, { boss: bossStats(player, 'daily') }, { seed });
      if (result.winner === 0) wins++;
      if (result.timeout) timeouts++;
      hp += result.ratios[1];
    }
    results.push({ level, name, attempts: 1000, wins, losses: 1000 - wins, timeouts,
      uniqueTeams: teams.size, meanRemainingBossHpRatio: hp / 1000 });
  }
}

console.log(JSON.stringify({ total: results.reduce((sum, row) => sum + row.attempts, 0), results }, null, 2));
