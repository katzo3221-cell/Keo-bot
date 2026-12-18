'use strict';

const assert = require('node:assert/strict');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { fromEnvironment, verifyTarget, markerId } = require('./zoo-perf-target.cjs');

const { send, deliverAudit } = require('./zoo-audit-ipc.cjs');
const { once } = require('node:events');

const app = process.env.KEO_PERF_APP;
const load = file => require(join(app, file));
const balance = 100_000;
const startingGear = { net: { code: '021', durability: 20 }, crystal: { code: '031', durability: 20 } };
const team = ['ant', 'bee', 'snail'];
const baseOwned = { ant: 5, bee: 5, snail: 5 };
const ownedFixture = index => `910000000000${String(index).padStart(7, '0')}`;

async function seed(db, target, count) {
  const recognized = await verifyTarget(db, target, { preparing: true });
  const proof = db.collection('zoo_perf_provenance');
  if (!recognized) await proof.insertOne({ _id: markerId, purpose: 'synthetic-only', database: target.database, state: 'empty' });
  const claim = await proof.updateOne({ _id: markerId, state: 'empty' }, { $set: { state: 'seeding' } });
  assert.equal(claim.modifiedCount, 1, 'Synthetic fixture has already been claimed');
  const { newState, summarizeState } = load('utils/zoo/migration');
  const { species } = load('data/zoo/catalog');
  const cutover = load('utils/zoo/cutover');
  const discoveries = Object.fromEntries([...new Set([...team, ...species.slice(0, 42).map(row => row.id)])]
    .map(id => [id, { source: 'fixture' }]));
  const state = { ...newState(true), owned: baseOwned, team, discoveries,
    equipped: startingGear, equipment: { '011': { 20: 2 } } };
  for (let offset = 0; offset < count; offset += 40) {
    await db.collection('users').insertMany(Array.from({ length: Math.min(40, count - offset) }, (_, position) => {
      const index = offset + position;
      return { userId: ownedFixture(index), username: 'Synthetic', rulesAcceptedVersion: 1,
        lang: index % 2 ? 'mm' : 'en', level: 15, exp: 0, battleLevel: 15, battleExp: 0, balance,
        zooV2: state, ...summarizeState(state) };
    }));
  }
  await cutover.prepare(db);
  const marker = await cutover.activate(db, await cutover.checkpoint(db));
  await proof.updateOne({ _id: markerId, state: 'seeding' },
    { $set: { state: 'ready', players: count, cutoverId: marker.id, discoveries: Object.keys(discoveries) } });
  return { cutoverId: marker.id, players: count };
}

async function audit(db, scheduled, { normalOperationIds, proofOperationIds } = {}) {
  const target = fromEnvironment(process.env);
  await verifyTarget(db, target);
  const { config } = load('data/zoo/config');
  const { byId, rankOrder } = load('data/zoo/catalog');
  const { myanmarDay } = load('utils/zoo/unique');
  const gear = new Map(config.equipment.map(item => [item.code, item]));
  const fromMap = new Map(scheduled.map(row => [row.id, row]));
  const proof = await db.collection('zoo_perf_provenance').findOne({ _id: markerId });
  const expected = Array.from({ length: proof.players }, (_, index) => ({
    id: ownedFixture(index), balance, owned: { ...baseOwned }, equipped: structuredClone(startingGear),
    discoveries: new Set(proof.discoveries), hunts: 0, rolls: 0, team,
    stored: { '011:20': 2 }, pity: { L: 0, M: 0, DV: 0 }, drops: {},
  }));
  const byActor = new Map(expected.map(row => [row.id, row]));
  const issues = {};
  const fail = code => { issues[code] = (issues[code] ?? 0) + 1; };
  const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const battleIndex = new Map();
  for await (const record of db.collection('battle_records').find({}, { projection: { outcome: 1 } })) {
    battleIndex.set(record._id, hash(record.outcome));
  }
  const replays = new Set();
  for await (const row of db.collection('battle_replays').find({}, { projection: { _id: 1 } })) replays.add(row._id);
  let receipts = 0;
  let battles = 0;
  let matchedReceipts = 0;
  let missingExpectedReceipts = 0;
  const expectedReceipts = scheduled.filter(row => row.accepted).length;
  const ledgerDigest = createHash('sha256');
  const normalDigest = createHash('sha256');
  const normalIds = new Set(normalOperationIds ?? scheduled.map(row=>row.id));
  const proofIds=new Set(proofOperationIds??[]);
  assert.ok(proofIds.size<=2 && [...proofIds].every(id=>fromMap.has(id)),'Invalid proof operation IDs');
  const proofReceipts=[];
  const receiptIdentities=[];
  let normalReceipts=0;
  if (fromMap.size !== scheduled.length) fail('duplicate-scheduled-operation');
  // The harness admits one command per fixture player at a time during timed load.
  // Sort by the creation order encoded in deterministic message IDs.
  for await (const row of db.collection('animal_transactions').find().sort({ _id: 1 })) {
    receipts++;
    const request = fromMap.get(row._id);
    const player = byActor.get(row.actor);
    if (!request || !player || request.actor !== row.actor || request.kind !== row.kind) {
      fail('unexpected-receipt');
      continue;
    }
    if (request.receipt) fail('duplicate-receipt');
    request.receipt = true;
    matchedReceipts++;
    if(proofOperationIds) receiptIdentities.push([row._id,row.actor,row.kind]);
    if(proofIds.has(row._id)) proofReceipts.push(require('./zoo-replay-evidence.cjs').receiptEvidence(row));
    const digestRow=JSON.stringify([row._id,row.actor,row.kind,row.mintedCoins,row.burnedCoins,row.result]) + '\n';
    ledgerDigest.update(digestRow);
    if (normalIds.has(row._id)) { normalDigest.update(digestRow); normalReceipts++; }
    if (!Number.isSafeInteger(row.mintedCoins) || !Number.isSafeInteger(row.burnedCoins)) fail('invalid-ledger');
    player.balance += row.mintedCoins - row.burnedCoins;
    if (row.kind === 'hunt') {
      player.hunts++;
      const caught = row.result.caught;
      if (!Array.isArray(caught) || !caught.length || caught.length > config.hunt.maxCatches ||
          row.burnedCoins !== 10) fail('hunt-receipt');
      for (const id of caught) {
        if (byId[id]?.kind !== 'active') fail('unknown-species');
        player.owned[id] = (player.owned[id] ?? 0) + 1;
        player.discoveries.add(id);
        player.rolls++;
        for (const rank of Object.keys(player.pity)) {
          player.pity[rank] = rankOrder.indexOf(byId[id]?.rank) >= rankOrder.indexOf(rank) ? 0 : player.pity[rank] + 1;
        }
      }
      for (const [kind, item] of Object.entries(player.equipped)) {
        if (--item.durability === 0) delete player.equipped[kind];
      }
      if (row.result.drop) {
        const drop = gear.get(row.result.drop);
        if (!drop) fail('unknown-equipment');
        else {
          const stack = `${drop.code}:${drop.durability}`;
          player.stored[stack] = (player.stored[stack] ?? 0) + 1;
        }
        const day = myanmarDay(row.at);
        player.drops[day] = (player.drops[day] ?? 0) + 1;
        if (player.drops[day] > config.hunt.dropCap) fail('equipment-drop-cap');
      }
    }
    if (row.kind === 'equip') {
      const { code, durability } = row.result;
      const slot = gear.get(code).type;
      const stack = `${code}:${durability}`;
      if (!player.stored[stack]) fail('equip-receipt');
      if (--player.stored[stack] === 0) delete player.stored[stack];
      const previous = player.equipped[slot];
      if (previous) {
        const key = `${previous.code}:${previous.durability}`;
        player.stored[key] = (player.stored[key] ?? 0) + 1;
      }
      player.equipped[slot] = { code, durability };
    }
    if (row.kind === 'battle-team') player.team = row.result.team;
    if (row.kind === 'battle-pve') {
      battles++;
      if (battleIndex.get(row._id) !== hash(row.result.outcome) || !replays.delete(row._id)) fail('battle-outcome');
      battleIndex.delete(row._id);
    }
  }
  for (const request of scheduled) if (request.accepted && request.kind && !request.receipt) { missingExpectedReceipts++; fail('missing-receipt'); }
  if (battleIndex.size || replays.size) fail('battle-record-count');
  if(proofReceipts.length!==proofIds.size) fail('missing-proof-receipt');
  let checkedPlayers = 0;
  for await (const doc of db.collection('users').find()) {
    const player = byActor.get(doc.userId);
    if (!player) { fail('unknown-player'); continue; }
    checkedPlayers++;
    const state = doc.zooV2;
    if (doc.balance !== player.balance || doc.balance < 0) fail('balance');
    if (state.totalHunts !== player.hunts || state.totalAnimalRolls !== player.rolls) fail('hunt-counters');
    const record = (a,b) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k,v]) => b[k] === v);
    if (!record(player.owned, state.owned)) fail('owned-animals');
    if (!record(player.pity, state.pity)) fail('pity');
    if (!record(player.stored, Object.fromEntries(Object.entries(state.equipment ?? {})
      .flatMap(([id, stack]) => Object.entries(stack).map(([durability, quantity]) => [`${id}:${durability}`, quantity]))))) fail('equipment-stock');
    if (!record(Object.fromEntries([...player.discoveries].map(id => [id, true])),
      Object.fromEntries(Object.keys(state.discoveries).map(id => [id, true])))) fail('discoveries');
    if (!record(Object.fromEntries(Object.entries(player.equipped).map(([name, entry]) => [name, `${entry.code}:${entry.durability}`])),
      Object.fromEntries(Object.entries(state.equipped ?? {}).map(([name, entry]) => [name, `${entry.code}:${entry.durability}`])))) fail('durability');
    if (JSON.stringify(player.team) !== JSON.stringify(state.team)) fail('team');
    if (doc.collectedCount !== [...player.discoveries].filter(id => byId[id]?.kind === 'active').length) fail('collection-count');
  }
  if (checkedPlayers !== proof.players) fail('player-count');
  const fences = await db.collection('zoo_cutover').countDocuments({ _id: /^writer:/, id: proof.cutoverId, phase: 'active' });
  if (fences !== 32) fail('writer-fences');
  return { receipts, battles, checkedPlayers, fences, scheduledOperations: scheduled.length, expectedReceipts,
    matchedReceipts, missingExpectedReceipts, ledgerDigest: ledgerDigest.digest('hex'), normalReceipts,
    normalLedgerDigest: normalDigest.digest('hex'), ...(proofOperationIds?{proofReceipts,receiptIdentities}:{}), violations: issues };
}

module.exports = { seed, audit, ownedFixture };

if (require.main === module) {
  let stage = 'connect';
  (async () => {
    const target = fromEnvironment(process.env);
    const { MongoClient } = load('node_modules/mongoose').mongo;
    const client = await new MongoClient(target.uri, { maxPoolSize: 2, serverSelectionTimeoutMS: 5000 }).connect();
    try {
      const db = client.db(target.database);
      stage = 'ready';
      const [[message]] = await Promise.all([once(process, 'message'), send({ ready: true })]);
      stage = process.argv[2] === 'seed' ? 'seed' : 'audit';
      if (stage === 'seed') {
        await send({ result: await seed(db, target, message.players) });
      } else {
        const result = await audit(db, message.schedule, message);
        stage = 'evidence';
        await deliverAudit(result, message.evidencePath, message.drop && target.mode !== 'hosted' && (async () => {
          stage = 'cleanup';
          await verifyTarget(db, target);
          await db.dropDatabase();
        }));
      }
    } finally { await client.close(); }
  })().catch(async error => {
    process.exitCode = 1;
    const code = Number.isSafeInteger(error.code) ? error.code :
      error.message === 'audit-ack-invalid' ? error.message :
      error.name === 'AbortError' ? 'audit-ack-lost' :
      ['EACCES','ENOENT','ENOSPC','EROFS','EPIPE','ERR_IPC_CHANNEL_CLOSED','ERR_ASSERTION'].includes(error.code)
        ? error.code : 'fixture-check-failed';
    if (process.connected) await send({ error: code, stage }).catch(() => {});
  }).finally(() => { if (process.connected) process.disconnect(); });
}
