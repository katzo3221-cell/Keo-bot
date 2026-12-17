'use strict';

const { EventEmitter } = require('node:events');
const { AsyncLocalStorage } = require('node:async_hooks');
const { createHash } = require('node:crypto');
const { createHistogram, monitorEventLoopDelay } = require('node:perf_hooks');
const { join } = require('node:path');
const { readFileSync } = require('node:fs');
const { getHeapStatistics } = require('node:v8');
const { channel } = require('node:diagnostics_channel');
const { fromEnvironment, verifyTarget } = require('./zoo-perf-target.cjs');

const target = fromEnvironment(process.env);
if (!process.send || process.env.DISCORD_TOKEN !== 'isolated-zoo-performance' ||
    process.env.MONGO_URI !== target.uri || process.env.ZOO_V2_FINAL !== '0') {
  throw new Error('Synthetic transport is isolated to the verified performance target');
}

const detailed = process.env.KEO_PERF_MEMORY_DETAIL === '1';
const cacheExperiment = process.env.KEO_PERF_RELEASE_CACHE;
if ((detailed || cacheExperiment) && target.mode !== 'local') throw Error('Memory profiles require local isolation');
const checkpoints = {};
const checkpoint = name => {
  if (detailed) checkpoints[name] = require('./zoo-memory-profile.cjs').heapSnapshot();
};
checkpoint('pre-dependencies');
const load = name => require(join(process.env.KEO_PERF_APP, 'node_modules', name));
const mongoose = load('mongoose');
checkpoint('mongoose-loaded');
load('dotenv').config = () => ({ parsed: {} });
const { Client, REST } = load('discord.js');
checkpoint('discord-loaded');
const scope = new AsyncLocalStorage();
// Qualification-only compact proof; no image capture or native preloading.
if (process.env.KEO_PERF_REPLAY_EVIDENCE === '1') {
  if (!['kernel','local'].includes(target.mode)) throw Error('Replay evidence requires isolated local target');
  const {outcomeEvidence}=require('./zoo-replay-evidence.cjs');
  const renderer=require(join(process.env.KEO_PERF_APP,'utils/zoo/render'));
  const original=renderer.render;
  renderer.render=outcome=>{
    const running=scope.getStore();
    if (running?.proveReplay) {
      if (running.renderEvidence) throw Error('Multiple render inputs for one replay command');
      running.renderEvidence=outcomeEvidence(outcome);
    }
    return original(outcome);
  };
}
const random = require(join(process.env.KEO_PERF_APP, 'utils/zoo/random'));
const originalSeed = random.seed;
random.seed = () => {
  const request = scope.getStore();
  return request ? createHash('sha256').update(JSON.stringify([process.env.KEO_PERF_SEED, request.id, request.seedCount++]))
    .digest('hex').slice(0, 32) : originalSeed();
};
let simulatedServiceBytes = 0;
const memoryPath = join(process.env.KEO_PERF_APP, 'utils/zoo/memory.js');
if (['local', 'budget'].includes(target.mode) && require('node:fs').existsSync(memoryPath)) {
  const memory = require(memoryPath);
  memory.memoryPressure = memory.createMemoryGuard({ read: () => Math.max(simulatedServiceBytes, process.memoryUsage.rss()),
    onChange: (state, bytes) => console.warn('[Zoo] Simulated memory pressure', { state, bytes }) });
}
const loop = monitorEventLoopDelay({ resolution: 20 });
const pendingCollectors = new Set();
const pool = { open: 0, checkedOut: 0, maxCheckedOut: 0, commands: 0, inFlight: 0, maxInFlight: 0,
  conflicts: 0, duplicateKeys: 0, aborts: 0, failed: 0 };
const dbTimes = createHistogram();
const txTimes = createHistogram();
const simTimes = createHistogram();
const encodeTimes = createHistogram();
const queueTimes = createHistogram();
const nativeTimes = createHistogram();
const pngSizes = createHistogram();
const renders = { requested: 0, png: 0, cacheHits: 0, fallback: 0, maxQueue: 0, maxActive: 0, maxSprites: 0, causes: {} };
const transactions = { attempts: 0, retries: 0, rejected: 0 };
let client;
let faults;
let unhandled = 0;
let connecting = true;
let profiler;

function residentBreakdown() {
  try {
    const fields = {};
    for (const match of readFileSync('/proc/self/smaps_rollup', 'utf8').matchAll(/^(Rss|Pss|Anonymous|Private_Dirty|Private_Clean|Shared_Clean|Shared_Dirty|Swap):\s+(\d+) kB$/gm)) fields[match[1]] = Number(match[2]) * 1024;
    return fields;
  } catch { return null; }
}

function push(histogram, number) {
  if (Number.isFinite(number) && number >= 0) histogram.record(Math.max(1, Math.round(number * 1000)));
}
function histogram(stats) {
  if (!stats.count) return { count: 0 };
  return { count: stats.count, p50: stats.percentile(50) / 1000, p95: stats.percentile(95) / 1000,
    p99: stats.percentile(99) / 1000, max: stats.max / 1000 };
}
function observePool(db) {
  for (const [event, field, delta] of [
    ['connectionCreated', 'open', 1], ['connectionClosed', 'open', -1],
    ['connectionCheckedOut', 'checkedOut', 1], ['connectionCheckedIn', 'checkedOut', -1],
  ]) db.on(event, () => {
    pool[field] = Math.max(0, pool[field] + delta);
    pool.maxCheckedOut = Math.max(pool.maxCheckedOut, pool.checkedOut);
  });
  db.on('commandStarted', ({ commandName }) => {
    if (commandName === 'abortTransaction') pool.aborts++;
    pool.inFlight++;
    pool.maxInFlight = Math.max(pool.maxInFlight, pool.inFlight);
  });
  db.on('commandSucceeded', ({ duration, reply }) => {
    pool.inFlight--;
    pool.commands++;
    for (const error of reply?.writeErrors ?? []) {
      pool.failed++;
      if (error.code === 112) pool.conflicts++;
      if (error.code === 11000) pool.duplicateKeys++;
    }
    push(dbTimes, duration);
  });
  db.on('commandFailed', ({ duration, failure, commandName }) => {
    if (commandName === 'commitTransaction' && (failure?.code === 91 || failure?.errorLabels?.includes('UnknownTransactionCommitResult'))) pool.uncertainCommitFailures = (pool.uncertainCommitFailures ?? 0) + 1;
    pool.inFlight--;
    pool.commands++;
    pool.failed++;
    if (failure?.code === 112) pool.conflicts++;
    if (failure?.code === 11000) pool.duplicateKeys++;
    push(dbTimes, duration);
  });
}

const nativeConnect = mongoose.mongo.MongoClient.prototype.connect;
mongoose.mongo.MongoClient.prototype.connect = function (...args) {
  observePool(this);
  return nativeConnect.apply(this, args);
};
const mongooseConnect = mongoose.connect.bind(mongoose);
mongoose.connect = async (uri, options) => {
  if (uri !== target.uri) throw Error('Synthetic transport blocked a different database target');
  const before = performance.now();
  // Mongoose may create model collections as soon as a connection opens.
  // Validate provenance using a read-only driver session before opening it.
  const preflight = new mongoose.mongo.MongoClient(uri, { maxPoolSize: 1, serverSelectionTimeoutMS: 5000 });
  try {
    await preflight.connect();
    const db = preflight.db(target.database);
    await verifyTarget(db, target);
    const marker = await db.collection('zoo_cutover').findOne({ _id: 'control' });
    if (marker?.id !== process.env.ZOO_CUTOVER_ID || marker.phase !== 'active') throw Error('Performance cutover mismatch');
  } finally { await preflight.close(); }
  // This override can only be reached inside the validated synthetic preload.
  const pool4 = process.env.KEO_PERF_EXPERIMENT_POOL4 === '1';
  if (pool4 && target.mode !== 'local') throw Error('Memory probe requires local target');
  checkpoint('application-modules-loaded');
  await mongooseConnect(uri, { ...options, ...(pool4 ? { maxPoolSize: 4 } : {}), monitorCommands: true });
  checkpoint('database-connected');
  if (connecting) performance.measure('perf.verified-db-connect', { start: before, end: performance.now() });
  return mongoose;
};

globalThis.fetch = async () => { throw Error('External HTTP is disabled during performance testing'); };
REST.prototype.request = async () => { throw Error('Live Discord requests are disabled during performance testing'); };
Client.prototype.login = async function (token) {
  if (token !== 'isolated-zoo-performance') throw Error('Real bot identities are disabled');
  client = this;
  this.user = { id: '0', tag: 'Synthetic workload' };
  this.emit('clientReady', this);
  loop.enable();
  connecting = false;
  checkpoint('application-ready');
  process.send({ phase: 'ready', startupMs: process.uptime() * 1000,
    timings: Object.fromEntries(performance.getEntriesByType('measure').map(row => [row.name, row.duration])) });
  return 'isolated-zoo-performance';
};
Client.prototype.isReady = () => Boolean(client);
process.on('unhandledRejection', () => { unhandled++; });
channel('keo.command').subscribe(status => {
  const running = scope.getStore();
  if (running) running.status = status;
});
channel('keo.zoo.transaction').subscribe(row => {
  if ('simulationMs' in row) return push(simTimes, row.simulationMs);
  transactions.retries += row.retries;
  transactions.attempts += 1 + row.retries;
  transactions.rejected += Number(row.rejected);
  push(txTimes, row.durationMs);
});
channel('keo.zoo.render').subscribe(row => {
  const { event, elapsedMs, activeRenders, spriteCount, queueLength } = row;
  renders.maxActive = Math.max(renders.maxActive, activeRenders);
  renders.maxQueue = Math.max(renders.maxQueue, queueLength);
  renders.maxSprites = Math.max(renders.maxSprites, spriteCount);
  if (event.startsWith('attachment') || event === 'sprite-fallback') return;
  renders.requested++;
  if (event === 'rendered') {
    renders.png++;
    if (cacheExperiment) setImmediate(() => {
      const renderer = require(join(process.env.KEO_PERF_APP, 'utils/zoo/render'));
      if (renderer.releaseIdleCache()) {
        renders.cacheReleases = (renders.cacheReleases ?? 0) + 1;
        if (cacheExperiment === 'release-cache-gc') global.gc();
      }
    });
    renders.cacheHits += Number(row.cacheHit);
    push(pngSizes, row.pngBytes);
    push(encodeTimes, row.encodeMs);
  } else {
    renders.fallback++;
    renders.causes[event] = (renders.causes[event] ?? 0) + 1;
  }
  push(queueTimes, row.queueMs);
  if (elapsedMs !== undefined) push(nativeTimes, row.nativeLoadMs);
});

function collector(lifetime) {
  const instance = new EventEmitter();
  const timer = setTimeout(() => instance.stop(), Math.min(lifetime, 120000)).unref();
  instance.ended = false;
  instance.stop = () => {
    if (instance.ended) return;
    instance.ended = true;
    pendingCollectors.delete(instance);
    clearTimeout(timer);
    instance.emit('end');
    instance.removeAllListeners();
  };
  pendingCollectors.add(instance);
  return instance;
}

async function run(command) {
  const { id, actor, content, fault } = command;
  const proveReplay=process.env.KEO_PERF_REPLAY_EVIDENCE==='1' && command.proveReplay===true;
  const state = { status: 'accepted', id, seedCount: 0, proveReplay };
  const start = performance.now();
  let first;
  let pngBytes = 0;
  let pngDigest;
  let settlement;
  const user = { id: actor, username: 'Synthetic', bot: false, displayAvatarURL: () => 'https://example.invalid/fixture.png' };
  const reply = async payload => {
    if (fault === 'attachment' && payload.files?.length) throw Object.assign(Error('synthetic'), { code: 50013 });
    first ??= performance.now() - start;
    const attachment = payload.files?.[0]?.attachment;
    pngBytes += attachment?.length ?? 0;
    if (Buffer.isBuffer(attachment)) pngDigest = createHash('sha256').update(attachment).digest('hex');
    // Baseline commits do not publish command outcomes.
    if (typeof payload === 'string' && (/slow down|please wait|ဖြည်းဖြည်းရိုက်ပါ|ခဏစောင့်ပါဦး/i.test(payload))) {
      state.status = 'cooldown';
    }
    return { edit: async () => {}, createMessageComponentCollector: options => collector(options.time ?? 60000) };
  };

  if (fault === 'disconnect') await mongoose.disconnect();
  if (fault === 'canvas') {
    const canvas = load('@napi-rs/canvas');
    settlement = canvas.createCanvas;
    canvas.createCanvas = () => { throw Error('synthetic native failure'); };
  }
  try {
    await scope.run(state, () => Promise.all(client.listeners('messageCreate').map(listener =>
      listener({ author: user, id, content, client, guildId: 'synthetic', reply, channel: { send: reply },
        mentions: { users: { first: () => null } } }))));
  } finally {
    if (settlement) load('@napi-rs/canvas').createCanvas = settlement;
    if (fault === 'disconnect') await mongoose.connect(target.uri, { maxPoolSize: 16, serverSelectionTimeoutMS: 5000 });
  }
  return { status: state.status, firstMs: first ?? null, latencyMs: performance.now() - start, pngBytes, pngDigest,
    ...(proveReplay?{commandIdentity:{id,actor,content},renderEvidence:state.renderEvidence}: {}) };
}

process.on('message', async packet => {
  const { request, type } = packet;
  if (type === 'memory') {
    if (Number.isSafeInteger(packet.bytes) && packet.bytes >= 0) simulatedServiceBytes = packet.bytes;
    return;
  }
  try {
    let result;
    if (type === 'profile-start' && target.mode === 'local' && process.env.KEO_PERF_PROFILE === '1') {
      const { Session } = require('node:inspector/promises');
      profiler = new Session();
      profiler.connect();
      await profiler.post('Profiler.enable');
      await profiler.post('Profiler.start');
      result = {};
    } else if (type === 'profile-stop' && profiler) {
      result = await profiler.post('Profiler.stop');
      profiler.disconnect();
      profiler = null;
    } else if (type === 'sample') {
      const heap = process.memoryUsage();
      const v8 = getHeapStatistics();
      result = { heap, resident: residentBreakdown(), heapPhysical: v8.total_physical_size,
        ...(detailed ? { heapSpaces: require('./zoo-memory-profile.cjs').heapSnapshot().spaces, checkpoints } : {}),
        canvasLoaded: Object.keys(require.cache).some(path => /[\\/]@napi-rs[\\/]canvas[\\/]/.test(path)),
        otherResidentEstimate: Math.max(0, heap.rss - heap.heapTotal - heap.external),
        resources: process.getActiveResourcesInfo(),
        activePlayers: require(join(process.env.KEO_PERF_APP, 'utils/gamblingState')).processingUsers.size, collectors: pendingCollectors.size,
        unhandled, pool, renders, transactions, db: histogram(dbTimes), tx: histogram(txTimes),
        simulation: histogram(simTimes), encode: histogram(encodeTimes), queue: histogram(queueTimes),
        nativeLoad: histogram(nativeTimes), pngSize: histogram(pngSizes), loop: { p95Ms: loop.percentile(95) / 1e6, maxMs: loop.max / 1e6 } };
    } else if (type === 'stop') {
      for (const menu of pendingCollectors) menu.stop();
      loop.disable();
      if (process.listenerCount('SIGTERM')) process.kill(process.pid, 'SIGTERM');
      else { await mongoose.disconnect(); process.exit(0); }
      process.disconnect();
      return;
    } else if (type === 'faultpoint') {
      if (target.mode === 'hosted') throw Error('Server failpoints are local-only');
      const timeout = packet.fault === 'timeout';
      const uncertain = packet.fault === 'uncertain';
      if (!['timeout','retry','uncertain'].includes(packet.fault)) throw Error('Unknown synthetic fault');
      await mongoose.connection.db.admin().command({ configureFailPoint: 'failCommand', mode: { times: 1 },
        data: timeout ? { failCommands: ['find', 'aggregate'], errorCode: 50 } : uncertain ?
          { failCommands: ['commitTransaction'], errorCode: 91, errorLabels: ['UnknownTransactionCommitResult'] } :
          { failCommands: ['update'], errorCode: 112, errorLabels: ['TransientTransactionError'] } });
      result = { armed: true };
    } else if (type === 'command' && client) {
      if (faults) throw Error('Another diagnostic fault is active');
      faults = packet.fault;
      try { result = await run(packet); } finally { faults = undefined; }
    }
    if (process.connected) process.send({ request, result });
  } catch (error) {
    if (process.connected) process.send({ request, error: Number.isSafeInteger(error.code) ? error.code : 'synthetic-command-failed' });
  }
});
