'use strict';

const { performance } = require('node:perf_hooks');
const { simulate, bossStats } = require('../utils/zoo/battle');
const { teamRating } = require('../utils/zoo/ranked');
const { resolveGame, selectBracket } = require('../utils/zoo/tournament');
const { render } = require('../utils/zoo/render');

const percentile = (samples, fraction) => [...samples].sort((a, b) => a - b)[Math.ceil(fraction * samples.length) - 1];
const input = [
  { ids: ['ant', 'bee', 'frog'], level: 5 },
  { ids: ['elephant', 'tiger', 'dragon'], level: 10 },
  { ids: ['infinitedragon', 'stardragon', 'galaxyphoenix'], level: 15 },
];
const output = {};

function benchmarkBoss(period, team) {
  const samples = [];
  let wins = 0;
  let points = 0;
  let final;
  const boss = bossStats(team, period);
  for (let i = 0; i < 5000; i++) {
    const start = performance.now();
    final = simulate(team, { boss }, { seed: `boss-benchmark:${period}:${i}` });
    samples.push(performance.now() - start);
    if (final.winner === 0) wins++;
    points += Math.floor(1000 * (boss.hp - final.teams[1][0].hp) / boss.hp);
  }
  return { results: { team, wins, attempts: 5000, meanPoints: points / 5000, p95Ms: percentile(samples, 0.95) }, final };
}

async function main() {
  const start = performance.now();
  const cpu = process.cpuUsage();
  let final;
  for (const period of ['daily', 'weekly']) {
    output[period] = [];
    for (const team of input.filter(team => period === 'daily' || team.level >= 10)) {
      const benchmark = benchmarkBoss(period, team);
      output[period].push(benchmark.results);
      final = benchmark.final;
    }
  }
  const rated = teamRating(input[1].ids, 10, 'Balanced', 0);
  const bracket = Array.from({ length: 32 }, (_, id) => ({ id, team: rated }));
  const samples = [];
  let games = 0;
  for (let i = 0; i < 100; i++) {
    const started = performance.now();
    const { selected } = selectBracket(bracket);
    if (selected.length !== 32) throw new Error('Incomplete benchmark bracket');
    for (let j = 0; j < 30; j++) {
      resolveGame([rated, rated], `tournament-benchmark:${i}`, j);
      games++;
    }
    const finalWins = [0, 0];
    for (let j = 30; Math.max(...finalWins) < 2; j++) {
      finalWins[resolveGame([rated, rated], `tournament-benchmark:${i}`, j).winner]++;
      games++;
    }
    samples.push(performance.now() - started);
  }
  output.tournament = { brackets: 100, games, computeP95Ms: percentile(samples, 0.95) };
  const rendering = [];
  let png;
  for (let i = 0; i < 40; i++) {
    const started = performance.now();
    png = await render(final);
    if (!png) throw new Error('Benchmark boss Canvas rendering failed');
    rendering.push(performance.now() - started);
  }
  output.canvas = { count: rendering.length, coldMs: rendering[0], warmP95Ms: percentile(rendering.slice(1), 0.95), bytes: png.length };
  output.total = { wallMs: performance.now() - start, cpuUs: process.cpuUsage(cpu), peakRssKiB: process.resourceUsage().maxRSS };
  console.log(JSON.stringify(output, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
