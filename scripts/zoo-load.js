'use strict';

const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const mongoose = require('mongoose');
const { User } = require('../models/User');
const { ZooTournament, TournamentEntry } = require('../models/ZooEvents');
const { BattleRecord } = require('../models/ZooBattle');
const { active } = require('../data/zoo/catalog');
const { initZoo } = require('../utils/zoo/startup');
const { newState } = require('../utils/zoo/migration');
const cutover = require('../utils/zoo/cutover');
const { teamRating } = require('../utils/zoo/ranked');

const mode = process.argv[2] ?? 'budget';
assert.ok(['budget', 'natural', 'strict'].includes(mode));
const duration = Number(process.argv[3] ?? 120);
const oldSpace = Number(process.argv[4] ?? 256);
const semiSpace = Number(process.argv[5] ?? 0);
const profile = process.argv[6] ?? 'mixed';
assert.ok(['mixed', 'normal'].includes(profile));
assert.ok(Number.isInteger(oldSpace) && oldSpace >= 96 && oldSpace <= 384);
assert.ok(Number.isInteger(semiSpace) && semiSpace >= 0 && semiSpace <= 32);
assert.ok(Number.isInteger(duration) && duration >= 15 && duration <= 1800);
const base = 'mongodb://127.0.0.1:27017';
const name = 'zoo_load_' + randomBytes(8).toString('hex');
const uri = `${base}/${name}?replicaSet=rs0&directConnection=true`;
const mib = 1048576;
const allocatedCpu = Number(process.env.ZOO_LOAD_CPU_VCPU ?? 0.15);
assert.ok(Number.isFinite(allocatedCpu) && allocatedCpu > 0 && allocatedCpu <= 1);
const ids = ['lion', 'tiger', 'elephant'];
const owner = n => String(910000000000000000n + BigInt(n));
let serial = 0;
const resources = readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim();
const memoryMax = readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim();
const kernelLimits = Number(resources.split(' ')[0]) / Number(resources.split(' ')[1]) === allocatedCpu &&
  Number(memoryMax) === 512 * mib;
const waves = Math.ceil(duration * 1000 / 1500);
const fixtureRoster = Math.max(768, waves * 7 + 16);
const marketUnits = Math.max(1000, waves + 24);

async function seed() {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  assert.equal((await mongoose.connection.db.admin().command({ hello: 1 })).setName, 'rs0');
  await User.init();
  await require('../models/LuckEvent').init();
  await initZoo();
  const db = mongoose.connection.db;
  const discovered = Object.fromEntries(active.slice(0, 65).map(animal => [animal.id, { source: 'fixture' }]));
  const account = index => ({
    _id: new mongoose.Types.ObjectId('69000000' + new mongoose.Types.ObjectId().toHexString().slice(8)),
    userId: owner(index), rulesAcceptedVersion: 1, username: 'Fixture', level: 15, battleLevel: 15,
    balance: 100000, lang: index % 2 ? 'mm' : 'en',
    zooV2: { ...newState(true), totalHunts: 100, discoveries: discovered, team: ids,
      owned: { lion: 2, tiger: 2, elephant: 2, ant: index === fixtureRoster - 1 ? marketUnits + 20 : 25, rabbit: 12 } },
    collectedCount: 65,
  });
  for (let offset = 0; offset < fixtureRoster + 24; offset += 192) {
    const batch = Array.from({ length: Math.min(192, fixtureRoster + 24 - offset) }, (_, index) => account(offset + index));
    await User.collection.insertMany(batch);
  }
  await cutover.prepare(db);
  const marker = await cutover.activate(db, await cutover.checkpoint(db));
  process.env.ZOO_V2_ENABLED = process.env.ZOO_V2_TRADING = '1';
  await require('../utils/zoo/trading').makeListing({ actor: owner(fixtureRoster - 1), id: 'load-market-stock' },
    'market', { id: 'ant', quantity: marketUnits }, 100);
  return marker.id;
}

async function scheduleTournament() {
  const created = new Date();
  const start = new Date(+created + 3000);
  const end = new Date(+created + 86400000);
  const event = 'weekly-tournament:load-fixture';
  const records = [];
  for (let index = 0; index < 8; index++) {
    const id = owner(fixtureRoster - 8 + index);
    const team = teamRating(ids, 15, 'Balanced', 0);
    records.push({ _id: `${event}:${id}`, event, owner: id, order: index, team, entries: ids });
    await User.collection.updateOne({ userId: id }, { $set: { [`zooV2.eventReservations.${event}`]: { entries: ids, until: end } } });
  }
  await TournamentEntry.insertMany(records);
  await ZooTournament.create({ _id: event, status: 'registration', sequence: records.length,
    opensAt: new Date(+created - 3600000), closesAt: start, startsAt: start, endsAt: end, seed: 'load-fixture' });
  return event;
}

function sampleProc(pid) {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).split(' ');
  return { ticks: Number(stat[11]) + Number(stat[12]), rss: Number(stat[21]) * 4096 };
}

function monitor(child) {
  let stopped = false;
  let record = sampleProc(child.pid);
  let since = performance.now();
  let allowance = 20;
  let peak = record.rss;
  let throttled = 0;
  const timer = setInterval(() => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const now = performance.now();
    try {
      const next = sampleProc(child.pid);
      peak = Math.max(peak, next.rss);
      if (!kernelLimits && mode === 'budget') {
        // Debit CPU consumed by all threads, including native rendering. Linux
        // exports ticks at 10 ms resolution in this environment.
        allowance = Math.min(20, allowance + (now - since) * allocatedCpu - (next.ticks - record.ticks) * 10);
        if (next.rss >= 512 * mib) return child.kill('SIGKILL');
        const stop = allowance < 0;
        if (stop !== stopped) {
          child.kill(stop ? 'SIGSTOP' : 'SIGCONT');
          if (stop) throttled++;
          stopped = stop;
        }
      }
      record = next;
      since = now;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }, 10);
  return {
    peak: () => peak, throttled: () => throttled,
    close() { clearInterval(timer); if (stopped) child.kill('SIGCONT'); },
  };
}

function rounded(number) { return Math.round(number * 100) / 100; }

function stats(rows) {
  const values = rows.filter(row => row.firstMs !== null).map(row => row.firstMs).sort((a, b) => a - b);
  const p95 = values[Math.ceil(values.length * 0.95) - 1];
  return { commands: rows.length, errors: rows.filter(row => row.error).length, noResponse: rows.length - values.length,
    p95Ms: Number.isFinite(p95) ? rounded(p95) : null, maxMs: values.length ? rounded(values.at(-1)) : null,
    completeP95Ms: rounded([...rows].sort((a, b) => a.fullMs - b.fullMs)[Math.ceil(rows.length * 0.95) - 1]?.fullMs ?? 0),
    png: rows.reduce((sum, row) => sum + (row.png ?? 0), 0), quizQuestions: rows.filter(row => row.question).length };
}

async function main() {
  if (mode === 'strict') {
    assert.ok(kernelLimits, `Strict soak requires cpu.max equivalent to ${allocatedCpu} vCPU and memory.max=536870912. Observed ${resources} and ${memoryMax}.`);
    const { inventory } = require('./staging/zoo-assets');
    const assets = await inventory(join(__dirname, '..', 'assets', 'zoo'), process.env.ZOO_DISCORD_EMOJI_MANIFEST);
    assert.ok(assets.complete, `Strict soak requires the final asset pack. ${JSON.stringify(assets.summary)}`);
  }
  let bot;
  let controls;
  let sampling;
  try {
    const marker = await seed();
    // A synthetic token and hard-coded loopback database are the only allowed targets for the shim.
    bot = fork(join(__dirname, '..', 'index.js'), [], {
      execArgv: [`--max-old-space-size=${oldSpace}`, ...(semiSpace ? [`--max-semi-space-size=${semiSpace}`] : []), '--require', join(__dirname, 'test-support', 'zoo-load-discord.cjs')],
      env: { PATH: process.env.PATH, LANG: 'C.UTF-8', PORT: '0', DISCORD_TOKEN: 'isolated-benchmark',
        MONGO_URI: uri, ZOO_CUTOVER_ID: marker, ZOO_V2_ENABLED: '1', ZOO_V2_TRADING: '1', ZOO_V2_FINAL: '1',
        ZOO_V2_RANKED: '1', ZOO_V2_RANKED_POLICY: JSON.stringify({ seasonStart: '2026-12-14' }),
        ZOO_V2_BOSS: '1', ZOO_V2_TOURNAMENT: '1' },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    controls = monitor(bot);
    const pending = new Map();
    bot.on('message', message => {
      const request = pending.get(message.request);
      if (request) { pending.delete(message.request); request.resolve(message); }
    });
    bot.on('exit', (code, signal) => {
      for (const request of pending.values()) request.reject(new Error(`Bot exited ${code ?? signal}`));
      pending.clear();
    });
    const call = (type, options = {}) => new Promise((resolve, reject) => {
      const request = ++serial;
      const timer = setTimeout(() => {
        pending.delete(request);
        reject(new Error(`Benchmark IPC timed out for ${type}`));
      }, 45000);
      pending.set(request, { resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); } });
      bot.send({ request, type, ...options }, error => {
        if (error) { clearTimeout(timer); pending.delete(request); reject(error); }
      });
    });
    await Promise.race([once(bot, 'message'), once(bot, 'exit').then(() => { throw new Error('Bot startup failed'); })]);
    await delay(5000);
    const idle = await call('sample');
    const renderOnce = await call('command', { id: 'warm', actor: owner(fixtureRoster - 12), content: 'kbattle easy' });
    assert.ok(renderOnce.reply && !renderOnce.error, JSON.stringify(renderOnce));
    await delay(3000);
    const warm = await call('sample');
    const before = await call('sample');
    const start = performance.now();
    let event;
    if (duration >= 30 && profile === 'mixed') event = await scheduleTournament();
    const rows = [];
    const memory = [];
    let inFlight = false;
    sampling = setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      void call('sample').then(state => memory.push(state)).catch(() => {}).finally(() => { inFlight = false; });
    }, 3000);
    const types = [['hunt', 'kh'], ['battle', 'kbattle hard'], ['dailyBoss', 'kboss daily fight'], ['weeklyBoss', 'kboss weekly fight'],
      ['marketList', 'kmarket list ant 1 100'], ['marketBuy', 'kmarket buy load-market-stock 1'], ['quiz', 'kquiz math']];
    let wave = 0;
    while ((performance.now() - start) / 1000 < duration) {
      const began = performance.now();
      const commands = profile === 'normal' ? [types[wave % types.length]] : types;
      await Promise.all(commands.map(async ([kind, content], index) => {
        const actor = owner((wave * types.length + index) % (fixtureRoster - 16));
        const row = await call('command', { id: `load-${wave}-${index}`, actor, content });
        rows.push({ kind, ...row });
      }));
      wave++;
      await delay(Math.max(0, (profile === 'normal' ? 2000 : 1500) - (performance.now() - began)));
    }
    clearInterval(sampling);
    const during = await call('sample');
    const elapsed = (performance.now() - start) / 1000;
    const burst = await Promise.all(Array.from({ length: profile === 'mixed' ? 24 : 0 }, (_, index) => {
      const [kind, content] = types[1 + index % 3];
      return call('command', { id: `load-burst-${index}`, actor: owner(fixtureRoster + index), content })
        .then(row => ({ kind, ...row }));
    }));
    const eventResult = event && await ZooTournament.findById(event).lean();
    const battles = await BattleRecord.aggregate([{ $group: { _id: '$mode', total: { $sum: 1 } } }]);
    const offers = await mongoose.connection.db.collection('animal_escrows').countDocuments({ kind: 'market' });
    const operationKinds = await mongoose.connection.db.collection('animal_transactions')
      .aggregate([{ $group: { _id: '$kind', total: { $sum: 1 } } }]).toArray();
    const report = {
      profile, applied: kernelLimits ? 'kernel cgroup' : mode === 'budget' ? 'process CPU budget and RSS watchdog' : 'host scheduling',
      requested: { vcpu: allocatedCpu, rssMiB: 512 }, cgroup: { cpu: resources, memory: memoryMax },
      v8: { oldSpaceMiB: oldSpace, semiSpaceMiB: semiSpace || 'default' }, durationSeconds: rounded(elapsed), idleMiB: rounded(idle.rss / mib), warmMiB: rounded(warm.rss / mib),
      firstBattleMs: rounded(renderOnce.fullMs), coldPng: Boolean(renderOnce.png), sustainedRssMiB: memory.map(row => rounded(row.rss / mib)),
      peakMiB: rounded(controls.peak() / mib), cpuPercentOfAllocation: rounded(
        (during.cpu.user + during.cpu.system - before.cpu.user - before.cpu.system) / (elapsed * 1000000 * allocatedCpu) * 100),
      cpuBudgetPauses: controls.throttled(), heapBeforeMiB: rounded(before.heapUsed / mib), heapAfterMiB: rounded(during.heapUsed / mib),
      activeResourcesBefore: before.resources, activeResourcesAfter: during.resources,
      overall: stats(rows), commands: Object.fromEntries(types.map(([kind]) => [kind, stats(rows.filter(row => row.kind === kind))])),
      burst: burst.length ? stats(burst) : null,
      tournament: eventResult && { status: eventResult.status, rounds: eventResult.rounds.length, rewards: eventResult.rewards.length },
      settled: { battles, offers, operationKinds }, fixtureRoster, syntheticAccounts: fixtureRoster + 24,
    };
    await delay(10000);
    const drained = await call('sample');
    report.peakMiB = rounded(Math.max(controls.peak(), drained.rss) / mib);
    report.drain = { rssMiB: rounded(drained.rss / mib), heapMiB: rounded(drained.heapUsed / mib),
      heapPhysicalMiB: rounded(drained.heapPhysical / mib), externalMiB: rounded(drained.external / mib),
      arrayBuffersMiB: rounded(drained.arrayBuffers / mib), resources: drained.resources };
    console.log(JSON.stringify(report, null, 2));
    const count = key => operationKinds.find(row => row._id === key)?.total ?? 0;
    const offered = kind => rows.filter(row => row.kind === kind).length;
    assert.equal(count('hunt'), offered('hunt'), 'each hunt must settle');
    assert.equal(count('market-create'), offered('marketList') + 1, 'each market listing and setup must settle');
    assert.equal(count('market-purchase'), offered('marketBuy'), 'each market purchase must settle');
    assert.equal(rows.filter(row => row.question).length, offered('quiz'), 'each quiz must serve a real question');
    assert.ok(rows.some(row => row.png > 0), 'at least one battle must produce a PNG');
    if (duration >= 60 && profile === 'mixed') assert.equal(eventResult?.status, 'finished', 'worker must complete the tournament under sustained traffic');
    assert.ok(burst.every(row => row.firstMs !== null && !row.error));
  } finally {
    clearInterval(sampling);
    controls?.close();
    if (bot?.exitCode === null && bot?.signalCode === null) {
      const ended = once(bot, 'exit');
      bot.send({ type: 'shutdown' });
      await ended;
    }
    if (mongoose.connection.name === name) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
