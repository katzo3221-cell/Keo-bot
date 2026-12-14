'use strict';

const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { config } = require('../data/zoo/config');
const catalog = require('../data/zoo/catalog');
const { simulate, STRATEGIES } = require('../utils/zoo/battle');
const { render } = require('../utils/zoo/render');
const { generator, pick, weighted } = require('../utils/zoo/random');
const { rankWeights, catchCount, equipment, rollRank, rollCrate } = require('../utils/zoo/rules');

function chooseTeam(pool, rng) {
  const available = [...pool];
  const result = [];
  for (let position = 0; position < 3; position++) {
    const animal = available.splice(Math.floor(rng() * available.length), 1)[0];
    result.push(animal.id);
  }
  return result;
}

const percentile = (array, fraction) => array.sort((a, b) => a - b)[Math.floor(array.length * fraction)];
const rounded = value => Number(value.toFixed(4));
const weights = rankWeights();
const N = 100000;
const cases = ['sameRank','adjacentRank','composition','identical','levelDifference','allSpecies'];

async function main() {
  const clock = performance.now();
  const selection = generator('zoo-v2-simulation-v1');
  const seen = new Set();
  const roles = new Set();
  const totals = Object.fromEntries(cases.map(key => [key, { battles: 0, left: 0, right: 0, draws: 0, timeouts: 0 }]));
  const times = [];
  let sample;
  let drawSeed;
  let timeoutSeed;
  for (let i = 0; i < N; i++) {
    const scenario = cases[i % cases.length];
    const rank = Math.floor(selection() * catalog.rankOrder.length);
    const pool = catalog.byRank[catalog.rankOrder[rank]];
    const adjacent = catalog.byRank[catalog.rankOrder[rank === 9 ? 8 : rank + 1]];
    const left = { ids: chooseTeam(pool, selection), level: 1, strategy: pick(STRATEGIES, selection) };
    const right = { ids: chooseTeam(pool, selection), level: 1, strategy: pick(STRATEGIES, selection) };
    if (scenario === 'adjacentRank') right.ids = chooseTeam(adjacent, selection);
    if (scenario === 'composition') {
      left.ids = chooseTeam(catalog.active.filter(animal => ['T','H'].includes(animal.role)), selection);
      right.ids = chooseTeam(catalog.active.filter(animal => ['A','S'].includes(animal.role)), selection);
    }
    if (scenario === 'identical') {
      right.ids = left.ids.slice();
      right.strategy = left.strategy;
    }
    if (scenario === 'levelDifference') {
      right.ids = left.ids.slice();
      right.strategy = left.strategy;
      right.level = 50;
    }
    if (scenario === 'allSpecies') {
      const focus = catalog.species[Math.floor(i / cases.length) % catalog.species.length];
      left.ids = [focus.id, ...chooseTeam(catalog.active.filter(animal => animal.id !== focus.id), selection).slice(0, 2)];
      right.ids = chooseTeam(catalog.active, selection);
    }
    const seed = `zoo-v2:${i}`;
    const before = performance.now();
    const result = simulate(left, right, { seed });
    times.push(performance.now() - before);
    assert.ok(result.rounds <= 12 && result.rounds > 0);
    for (const unit of result.teams.flat()) {
      assert.ok(unit.hp >= 0 && unit.hp <= unit.maxHp);
      seen.add(unit.id);
      roles.add(catalog.byId[unit.id].role);
    }
    if (i % 1000 === 0) assert.deepEqual(result, simulate(left, right, { seed }));
    const row = totals[scenario];
    row.battles++;
    if (result.winner === null) {
      row.draws++;
      drawSeed ??= { seed, left, right };
    } else row[result.winner === 0 ? 'left' : 'right']++;
    if (result.timeout) {
      row.timeouts++;
      timeoutSeed ??= { seed, left, right };
    }
    sample = result;
  }
  assert.equal(seen.size, 170);
  assert.equal(roles.size, 5);
  assert.ok(drawSeed && timeoutSeed);
  const mirror = totals.identical;
  const sideBias = Math.abs(mirror.left - mirror.right) / (mirror.left + mirror.right);
  assert.ok(sideBias < 0.03, `Identical team side bias ${sideBias}`);
  const elapsed = performance.now() - clock;
  const renderTimes = [];
  let pngBytes;
  for (let i = 0; i < 21; i++) {
    const before = performance.now();
    const png = await render(sample);
    assert.ok(png?.length);
    if (i) renderTimes.push(performance.now() - before);
    pngBytes = png.length;
  }

  const rng = generator('zoo-v2-loot-benchmark-v1');
  const weightsObserved = Array(10).fill(0);
  const pity = { L: 0, M: 0, DV: 0 };
  const pityObserved = Array(10).fill(0);
  let directCoins = 0;
  let animalValue = 0;
  let crateExp = 0;
  let catches = 0;
  for (let i = 0; i < N; i++) {
    weightsObserved[weighted(weights, rng)]++;
    pityObserved[catalog.rankOrder.indexOf(rollRank(pity, {}, rng))]++;
    const crate = rollCrate(rng);
    directCoins += crate.coins ?? 0;
    animalValue += crate.animal?.price ?? 0;
    crateExp += crate.exp ?? 0;
    catches += catchCount(equipment['027'], equipment['037'], rng);
  }
  assert.ok(Math.abs(weightsObserved[0] / N - 0.45) < 0.01);
  assert.ok(Math.abs(catches / N - 8.5) < 0.03);
  assert.ok(Math.abs(directCoins / N - 1000) < 20);
  assert.ok(Math.abs(crateExp / N - 42) < 1);
  console.log(JSON.stringify({
    battles: N, distinctSpecies: seen.size, uniqueSpecies: catalog.unique.filter(animal => seen.has(animal.id)).length,
    roles: [...roles].sort(), totals, sideBias: rounded(sideBias),
    simulationMs: { total: rounded(elapsed), p50: rounded(percentile(times, 0.5)), p95: rounded(percentile(times, 0.95)),
      p99: rounded(percentile(times, 0.99)), max: rounded(times.at(-1)) },
    canvasMs: { warmP50: rounded(percentile(renderTimes, 0.5)), warmP95: rounded(percentile(renderTimes, 0.95)), pngBytes },
    examples: { drawSeed, timeoutSeed },
    lootTrials: N, rankCounts: weightsObserved, pityRankCounts: pityObserved,
    observedCrateCoins: rounded(directCoins / N), observedCrateAnimalValue: rounded(animalValue / N),
    observedCrateProfileExp: rounded(crateExp / N), observedMaxGearCatches: rounded(catches / N),
  }, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
