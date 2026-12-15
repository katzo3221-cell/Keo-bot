'use strict';

const { config, freeze } = require('../../data/zoo/config');

const rules = freeze({
  protection: { highestRank: 1, pairedRank: 2, strongest: 0.15, individual: 0.25, team: 0.10 },
  crateRates: { easy: 0.01, normal: 0.02, hard: 0.03, expert: 0.04, nightmare: 0.05, casual: 0.02, ranked: 0.03 },
  boss: { attempts: 3, dailyLevel: 5, weeklyLevel: 10, dailyCoins: 1000, dailyExp: 100,
    weeklyCoins: 2000, weeklyCrates: 1, weeklyFloor: 3000, weeklyPerPlayer: 1200, qualification: 1000 },
  tournament: { prizes: [[20000, 3, 'Champion'], [10000, 2, 'Finalist'], [5000, 1], [5000, 1]] },
  event: { offsets: [0, 21, 42, 63], duration: 14, slots: 3, points: 200, days: 5 },
  achievements: { chronosturtle: 120, aurorastag: 5000, tempesteagle: 100 },
});

const dayMs = 86400000;
const dayStart = day => new Date(`${day}T00:00:00+06:30`);
const finalEnabled = (env = process.env) => env.ZOO_V2_ENABLED === '1' && env.ZOO_V2_FINAL === '1';
const featureEnabled = (name, env = process.env) => finalEnabled(env) && env[`ZOO_V2_${name}`] === '1';

function validate() {
  const sum = values => values.reduce((total, value) => total + value, 0);
  if (sum(rules.tournament.prizes.map(([coins]) => coins)) !== 40000 ||
      sum(rules.tournament.prizes.map(([, crates]) => crates)) !== 7) throw new RangeError('Invalid Zoo tournament reward budget');
  if (rules.event.offsets.length * rules.event.slots !== config.unique.capacity[1] ||
      rules.event.offsets.at(-1) + rules.event.duration > config.unique.minimumDuration / dayMs) {
    throw new RangeError('Invalid Zoo Unique event windows or allocation');
  }
  if (Object.keys(rules.achievements).length !== config.unique.capacity[4] ||
      Object.keys(rules.achievements).some(id => config.allocations[id][4] !== 1)) {
    throw new RangeError('Invalid Zoo achievement allocation');
  }
  for (const [mode, rate] of Object.entries(rules.crateRates)) {
    if (!(rate > 0 && rate <= 1)) throw new RangeError(`Invalid Zoo crate probability for ${mode}`);
  }
}

validate();

function qualifyingPve(mode, level) {
  const modes = Object.keys(config.battle.pve);
  const needed = level >= 15 ? 3 : level >= 10 ? 2 : level >= 5 ? 1 : 0;
  return modes.indexOf(mode) >= needed;
}

module.exports = { rules, dayMs, dayStart, featureEnabled, finalEnabled, qualifyingPve };
