'use strict';

const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const mongoose = require('mongoose');
const { User } = require('../models/User');
const { BossEvent, BossPlayer, ZooTournament } = require('../models/ZooEvents');
const { UniqueSeason, UniqueInstance, UniqueEvent } = require('../models/ZooUnique');
const { config } = require('../data/zoo/config');
const { byId, active } = require('../data/zoo/catalog');
const { newState } = require('../utils/zoo/migration');
const cutover = require('../utils/zoo/cutover');
const boss = require('../utils/zoo/boss');
const tournament = require('../utils/zoo/tournament');
const unique = require('../utils/zoo/unique');
const activities = require('../utils/zoo/uniqueActivities');
const hunting = require('../utils/zoo/hunting');
const { qualifyingPve, dayMs } = require('../utils/zoo/finalRules');
const { initZoo } = require('../utils/zoo/startup');
const { BattleRecord, battleCrate, pve } = require('../utils/zoo/battleService');
const { simulate, stats, bossStats } = require('../utils/zoo/battle');
const { playerOperation } = require('../utils/zoo/store');

const uri = process.env.ZOO_TEST_MONGO_URI;
const allowed = /^mongodb:\/\/(?:127\.0\.0\.1|localhost):27017\/zoo_v2_test\?replicaSet=rs0(?:&directConnection=true)?$/.test(uri ?? '');
if (uri && !allowed) throw new Error('Final Zoo tests require a disposable loopback replica set');
const dbName = 'zoo_v2_final_' + randomUUID().replaceAll('-', '');
const at = new Date('2026-12-14T03:00:00Z');
const lineup = ['infinitedragon', 'stardragon', 'galaxyphoenix'];
const battleInput = { ids: lineup, level: 15, strategy: 'Balanced', effective: lineup.map(id => stats(byId[id], 15)) };
const action = (actor, time = at, entropy = 'final-fixture', id = randomUUID()) =>
  ({ actor, at: time, clock: () => +time, id, entropy });
const verify = (name, callback) => test(name, { skip: !allowed, timeout: 45000 }, callback);
const read = userId => User.findOne({ userId }).lean();
const winners = results => results.filter(result => result.status === 'fulfilled');
const discoveries = (count = 60) => Object.fromEntries(active.slice(0, count).map(animal => [animal.id, { source: 'test', at: null }]));

async function player(id, fields = {}, zoo = {}) {
  return User.create({ userId: id, rulesAcceptedVersion: 1, battleLevel: 15, level: 15, balance: 10000, boxes: 0,
    zooV2: { ...newState(true), discoveries: discoveries(), owned: Object.fromEntries(lineup.map(id => [id, 1])), team: lineup, ...zoo },
    ...fields });
}

before(async () => {
  if (!allowed) return;
  process.env.ZOO_V2_ENABLED = process.env.ZOO_V2_FINAL = process.env.ZOO_V2_BOSS = process.env.ZOO_V2_TOURNAMENT = '1';
  await mongoose.connect(uri, { dbName, serverSelectionTimeoutMS: 5000 });
  await User.init();
  await require('../models/LuckEvent').init();
  await initZoo();
  const db = mongoose.connection.db;
  await cutover.prepare(db);
  await cutover.activate(db, await cutover.checkpoint(db));
  await unique.initializeSeason(new Date('2026-12-13T17:30:00Z'), new Date('2027-03-20T17:30:00Z'));
});

after(async () => {
  if (allowed && mongoose.connection.name === dbName) {
    try { await mongoose.connection.dropDatabase(); } finally { await mongoose.disconnect(); }
  }
});

verify('daily boss locks team, settles a single capped reward under racing attempts, and enforces the shard cap', async () => {
  const day = unique.myanmarDay(at);
  await player('daily', {}, { battleDay: { date: day, coins: 29980, exp: 4970, crates: 4, opponents: {} },
    shardTasks: { day, rules: 2, hunts: 50, pve: 5, boss: 0, claims: [], awarded: 0 } });
  const opponent = { boss: bossStats(battleInput, 'daily') };
  const candidate = Array.from({ length: 300 }, (_, index) => `daily:${index}`)
    .find(seed => simulate(battleInput, opponent, { seed }).winner === 0);
  assert.ok(candidate);
  const first = action('daily', at, candidate);
  // Reserve one attempt with two simultaneous deliveries of the same operation.
  // The database does not promise FIFO ordering among distinct concurrent requests.
  const duplicate = await Promise.allSettled([boss.fightBoss(first, 'daily'), boss.fightBoss(first, 'daily')]);
  const attempts = [...duplicate, ...await Promise.allSettled(
    Array.from({ length: 3 }, () => boss.fightBoss(action('daily', at, candidate), 'daily')))];
  assert.deepEqual(attempts.filter(result => result.status === 'rejected').map(result => result.reason.code),
    ['boss-attempt-limit']);
  assert.equal(winners(attempts).length, 4);
  assert.deepEqual(attempts[0].value, attempts[1].value);
  const stored = await BossPlayer.findById(`daily:${day}:daily`).lean();
  assert.equal(stored.attempts, 3);
  assert.equal(stored.cleared, true);
  assert.equal(stored.snapshot.effective.length, 3);
  const account = await read('daily');
  assert.equal(account.balance, 10020);
  assert.equal(account.battleExp, 30);
  assert.equal(account.boxes, 1);
  assert.deepEqual(account.zooV2.battleDay, { date: day, coins: 30000, exp: 5000, crates: 5 });
  const claims = await Promise.allSettled(['hunts', 'pve', 'boss'].map(task => unique.claimTask(action('daily'), task)));
  assert.equal(winners(claims).length, 2);
  assert.equal((await read('daily')).zooV2.shards, 20);
});

verify('daily boss unordered race preserves three distinct attempts and one reward', async t => {
  const owner = 'daily-unordered-race';
  const day = unique.myanmarDay(at);
  await player(owner, {}, { battleDay: { date: day, coins: 29980, exp: 4970, crates: 4, opponents: {} },
    shardTasks: { day, rules: 2, hunts: 50, pve: 5, boss: 0, claims: [], awarded: 0 } });
  const opponent = { boss: bossStats(battleInput, 'daily') };
  const candidate = Array.from({ length: 300 }, (_, index) => `daily:${index}`)
    .find(seed => simulate(battleInput, opponent, { seed }).winner === 0);
  assert.ok(candidate);
  const first = action(owner, at, candidate);
  const actions = [first, first, ...Array.from({ length: 3 }, () => action(owner, at, candidate))];
  const attempts = await Promise.allSettled(actions.map(input => boss.fightBoss(input, 'daily')));
  t.diagnostic('Unordered outcomes: ' + JSON.stringify(attempts.map(result =>
    result.status === 'fulfilled' ? { status: result.status, attempts: result.value.attempts } :
      { status: result.status, code: result.reason?.code })));
  // Either both duplicate deliveries win the same slot, or both lose to the
  // three distinct competitors. Both schedules must preserve the same ledger.
  assert.equal(attempts[0].status, attempts[1].status);
  if (attempts[0].status === 'fulfilled') {
    assert.deepEqual(attempts[0].value, attempts[1].value);
    assert.equal(winners(attempts).length, 4);
  } else {
    assert.equal(winners(attempts).length, 3);
  }
  const accepted = new Map();
  for (const [index, result] of attempts.entries()) {
    if (result.status === 'fulfilled') accepted.set(actions[index].id, { input: actions[index], value: result.value });
    else assert.equal(result.reason?.code, 'boss-attempt-limit');
  }
  assert.equal(accepted.size, 3);
  const stored = await BossPlayer.findById(`daily:${day}:${owner}`).lean();
  assert.equal(stored.attempts, 3);
  assert.equal(stored.cleared, true);
  assert.equal(stored.snapshot.effective.length, 3);
  const receipts = await mongoose.connection.db.collection('animal_transactions')
    .find({ actor: owner, kind: 'boss-daily' }).toArray();
  assert.equal(receipts.length, 3);
  assert.deepEqual(receipts.map(row => row._id).sort(), [...accepted.keys()].sort());
  assert.equal(receipts.reduce((sum, row) => sum + row.mintedCoins, 0), 20);
  assert.equal(receipts.filter(row => row.mintedCoins === 20).length, 1);
  for (const { input, value } of accepted.values()) assert.deepEqual(await boss.fightBoss(input, 'daily'), value);
  await assert.rejects(boss.fightBoss(action(owner, at, candidate), 'daily'), { code: 'boss-attempt-limit' });
  const account = await read(owner);
  assert.equal(account.balance, 10020);
  assert.equal(account.battleExp, 30);
  assert.equal(account.boxes, 1);
  assert.deepEqual(account.zooV2.battleDay, { date: day, coins: 30000, exp: 5000, crates: 5 });
  assert.equal((await BossPlayer.findById(`daily:${day}:${owner}`).lean()).attempts, 3);
  assert.equal(await mongoose.connection.db.collection('animal_transactions').countDocuments({ actor: owner, kind: 'boss-daily' }), 3);
  const claims = await Promise.allSettled(['hunts', 'pve', 'boss'].map(task => unique.claimTask(action(owner), task)));
  assert.equal(winners(claims).length, 2);
  assert.equal((await read(owner)).zooV2.shards, 20);
});

verify('weekly boss counts separate days, allows attempts after defeat, and settles both outcomes once', async () => {
  const window = boss.periodWindow('weekly', at);
  const priorDay = new Date(+window.startsAt - dayMs);
  for (let i = 0; i < 3; i++) {
    const owner = `weekly-prior-${i}`;
    await player(owner);
    await hunting.hunt(action(owner, priorDay));
  }
  await player('weekly-prior-rival');
  await BattleRecord.create({ _id: 'weekly-prior-casual', mode: 'casual', at: priorDay,
    players: ['weekly-prior-0', 'weekly-prior-rival'] });
  await player('weekly-prior-training');
  await BattleRecord.create({ _id: 'weekly-prior-training', mode: 'training', at: priorDay, players: ['weekly-prior-training'] });
  const week = await boss.createWeek(window, { at, clock: () => +at });
  assert.equal(week.population, 4);
  assert.equal(week.initialHp, 4800);
  const personal = { boss: bossStats(battleInput, 'weekly') };
  const seed = Array.from({ length: 2000 }, (_, index) => `weekly:${index}`).find(seed =>
    simulate(battleInput, personal, { seed }).teams[1][0].hp === 0);
  assert.ok(seed);
  for (let i = 0; i < 3; i++) await player(`weekly-${i}`);
  for (const time of [at, new Date(+at + dayMs)]) {
    await Promise.all(Array.from({ length: 3 }, (_, i) => boss.fightBoss(action(`weekly-${i}`, time, seed), 'weekly')));
  }
  const ended = await BossEvent.findById(window._id).lean();
  assert.equal(ended.remainingHp, 0);
  assert.equal(await BossPlayer.countDocuments({ event: window._id, qualified: true }), 3);
  const extra = await boss.fightBoss(action('weekly-0', new Date(+at + 2 * dayMs), seed), 'weekly');
  assert.equal(extra.attempts, 3);
  assert.equal(extra.remainingHp, 0);
  const afterEnd = { at: window.endsAt, clock: () => +window.endsAt };
  const rewards = await Promise.all([boss.settleWeekly(window._id, 'weekly-0', afterEnd), boss.settleWeekly(window._id, 'weekly-0', afterEnd)]);
  assert.deepEqual(rewards, Array(2).fill({ coins: 2000, crates: 1, shards: 50 }));
  assert.equal((await read('weekly-0')).balance, 12000);
  assert.equal((await read('weekly-0')).zooV2.shards, 50);
  const next = boss.periodWindow('weekly', afterEnd.at);
  await boss.createWeek(next, afterEnd);
  assert.equal((await BossEvent.findById(next._id)).initialHp, 3600);
  for (const time of [afterEnd.at, new Date(+afterEnd.at + dayMs)]) await boss.fightBoss(action('weekly-1', time, seed), 'weekly');
  const result = await boss.settleWeekly(next._id, 'weekly-1', { at: next.endsAt, clock: () => +next.endsAt });
  assert.deepEqual(result, { coins: 0, crates: 0, shards: 50 });
});

verify('tournament persists automatic best of three, exact prizes, one Unique mint and one final PNG claim', async t => {
  const window = tournament.schedule(at);
  await tournament.processTournament(window.opensAt, () => +window.opensAt);
  const players = Array.from({ length: 8 }, (_, index) => `tournament-${index}`);
  for (const id of players) {
    await player(id);
    await tournament.tournamentJoin(action(id, window.opensAt), window._id);
  }
  await tournament.stepTournament(window._id, { at: window.closesAt, clock: () => +window.closesAt });
  const scheduled = { at: window.startsAt, clock: () => +window.startsAt };
  const started = performance.now();
  for (let i = 0; i < 12; i++) {
    if ((await ZooTournament.findById(window._id)).status === 'finished') break;
    await Promise.all([tournament.stepTournament(window._id, scheduled), tournament.stepTournament(window._id, scheduled)]);
  }
  const event = await ZooTournament.findById(window._id).lean();
  t.diagnostic(`Persisted 8-player tournament settlement: ${(performance.now() - started).toFixed(2)} ms`);
  assert.equal(event.status, 'finished');
  assert.equal(event.rounds.length, 3);
  assert.ok(event.rounds.flat().every(fixture => fixture.players.includes(fixture.winner)));
  assert.ok([2, 3].includes(event.rounds[2][0].games.length));
  assert.equal(event.rewards.reduce((sum, row) => sum + row.coins, 0), 40000);
  assert.equal(event.rewards.reduce((sum, row) => sum + row.crates, 0), 7);
  const payouts = Object.fromEntries(event.rewards.map(reward => [reward.owner, reward.coins]));
  assert.equal(Object.keys(payouts).length, 4, JSON.stringify(event.rounds));
  for (const owner of players) assert.equal((await read(owner)).balance, 10000 + (payouts[owner] ?? 0),
    JSON.stringify({ owner, champion: event.champion, rewards: event.rewards, rounds: event.rounds }));
  assert.equal(payouts[event.champion], 20000);
  assert.equal(await UniqueInstance.countDocuments({ method: 'tournament', originalOwner: event.champion }), 1);
  assert.equal(await tournament.stepTournament(window._id, scheduled), null);
  const claims = await Promise.all([tournament.finalImage(window._id), tournament.finalImage(window._id)]);
  assert.equal(claims.filter(Boolean).length, 1);
  assert.ok(await BattleRecord.exists({ _id: event.finalRecord }));
});

verify('Unique event retries persist one audited selection, retain unused slots and skip prior winners', async () => {
  const season = await UniqueSeason.findById(config.unique.season).lean();
  const first = activities.eventWindow(season, 0);
  const second = activities.eventWindow(season, 1);
  for (const id of ['event-a', 'event-b']) await player(id);
  async function qualify(id, window) {
    for (let day = 0; day < 5; day++) {
      const when = new Date(+window.startsAt + day * dayMs + 60000);
      for (let step = 0; step < 4; step++) {
        await playerOperation({ ...action(id, when), kind: 'fixture-event-pve' }, async (user, _state, context) => {
          await activities.eventActivity(user, context, 'pve');
          return { result: {} };
        });
      }
    }
  }
  await qualify('event-a', first);
  const settle = { at: first.endsAt, clock: () => +first.endsAt, entropy: 'audit-draw' };
  const results = await Promise.all([activities.settleEvent(season, 0, settle), activities.settleEvent(season, 0, settle)]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(results[0].winners.length, 1);
  assert.equal(results[0].unfilled, 2);
  assert.equal((await UniqueEvent.findById(first._id)).seed, 'audit-draw');
  await qualify('event-a', second);
  await qualify('event-b', second);
  const next = await activities.settleEvent(season, 1, { at: second.endsAt, clock: () => +second.endsAt, entropy: 'audit-next' });
  assert.deepEqual(next.winners.map(winner => winner.owner), ['event-b']);
  assert.equal(next.unfilled, 4);
});

verify('achievement completion races and shard crafts respect per-account and species supply', async () => {
  await player('achievement-a', {}, { totalHunts: 4999, shards: 2000 });
  await player('achievement-b', {}, { totalHunts: 4999, shards: 2000 });
  const race = await Promise.allSettled([
    hunting.hunt(action('achievement-a')), hunting.hunt(action('achievement-b')),
    unique.craft(action('achievement-a')), unique.craft(action('achievement-a')),
  ]);
  assert.equal(winners(race).length, 3);
  assert.equal(await UniqueInstance.countDocuments({ method: 'achievement', speciesId: 'aurorastag' }), 1);
  assert.equal((await read('achievement-a')).zooV2.shards, 1000);
  await player('migrated-discovery', { collectedCount: 120 }, { discoveries: discoveries(120) });
  await activities.processUnique(at, () => +at);
  assert.ok(await UniqueInstance.exists({ method: 'achievement', speciesId: 'chronosturtle', owner: 'migrated-discovery' }));
  const counts = await UniqueSeason.findById(config.unique.season).lean();
  const totals = config.unique.methods.map((method, index) => {
    let total = 0;
    for (const [species, allocations] of Object.entries(config.allocations)) {
      const amount = counts.counts[species]?.[method] ?? 0;
      assert.ok(amount <= allocations[index]);
      total += amount;
    }
    assert.ok(total <= config.unique.capacity[index]);
    return total;
  });
  assert.equal(totals.reduce((sum, count) => sum + count, 0), await UniqueInstance.countDocuments());
  assert.ok(totals.reduce((sum, count) => sum + count, 0) <= 50);
});

verify('under-tier PvE does not advance the achievement and a qualifying production win can award Tempest Eagle', async () => {
  await player('pve-achievement', {}, { qualifyingPveWins: 99 });
  const easy = await pve(action('pve-achievement', at, 'under-tier'), 'easy');
  assert.equal(easy.outcome.winner, 0);
  assert.equal((await read('pve-achievement')).zooV2.qualifyingPveWins, 99);
  for (let attempt = 1; attempt <= 15; attempt++) {
    const instant = new Date(+at + attempt * config.battle.pveCooldown);
    const result = await pve(action('pve-achievement', instant, `qualifying:${attempt}`), 'expert');
    if (result.outcome.winner === 0) break;
  }
  assert.equal((await read('pve-achievement')).zooV2.qualifyingPveWins, 100);
  assert.ok(await UniqueInstance.exists({ method: 'achievement', speciesId: 'tempesteagle', owner: 'pve-achievement' }));
});

test('PvE qualification and victory crate rates follow the boundaries and daily cap', () => {
  for (const [level, rejected, accepted] of [[4, 'training', 'easy'], [5, 'easy', 'normal'], [10, 'normal', 'hard'], [15, 'hard', 'expert']]) {
    assert.equal(qualifyingPve(rejected, level), false);
    assert.equal(qualifyingPve(accepted, level), true);
  }
  const old = [process.env.ZOO_V2_ENABLED, process.env.ZOO_V2_FINAL];
  process.env.ZOO_V2_ENABLED = process.env.ZOO_V2_FINAL = '1';
  try {
    for (const [mode, probability] of Object.entries({ easy: 0.01, normal: 0.02, hard: 0.03,
      expert: 0.04, nightmare: 0.05, casual: 0.02, ranked: 0.03 })) {
      const user = { zooV2: {}, boxes: 0 };
      assert.equal(battleCrate(user, at, mode, () => probability), 0);
      for (let i = 0; i < 5; i++) assert.equal(battleCrate(user, at, mode, () => probability - 0.001), 1);
      assert.equal(battleCrate(user, at, 'dailyBoss', () => 0), 0);
      assert.equal(user.boxes, 5);
    }
  } finally {
    for (const [index, key] of ['ZOO_V2_ENABLED', 'ZOO_V2_FINAL'].entries()) {
      if (old[index] === undefined) delete process.env[key]; else process.env[key] = old[index];
    }
  }
});
