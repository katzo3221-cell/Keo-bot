'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const mongoose = require('mongoose');
const { User } = require('../models/User');
const original = require('../data/animals');
const cutover = require('../utils/zoo/cutover');
const { initZoo } = require('../utils/zoo/startup');
const trading = require('../utils/zoo/trading');
const { playerOperation, savePlayer, Operation } = require('../utils/zoo/store');

const exec = promisify(execFile);
const Docker = 'keo-zoo-failover-mongo';
const hosts = '127.0.0.1:27117,127.0.0.1:27118,127.0.0.1:27119';
const replica = 'rsZooPerf';
const uri = db => `mongodb://${hosts}/${db}?replicaSet=${replica}`;
const root = 'zoo_restore_' + randomBytes(6).toString('hex');
const fixtureCount = 960;
const path = `/tmp/${root}.archive`;
const at = () => new Date();
const owner = index => 'restore-player-' + index;

async function primary(client) {
  const hello = await client.db('admin').command({ hello: 1 });
  assert.equal(hello.setName, replica);
  assert.equal(hello.hosts.length, 3);
  assert.match(hello.primary, /^localhost:2711[789]$/);
  return hello.primary;
}

async function snapshotCopy(client, source, destination) {
  const host = await primary(client);
  const [address, port] = host.split(':');
  assert.equal(address, 'localhost');
  try {
    await exec('docker', ['exec', Docker, 'mongodump', '--host', '127.0.0.1', '--port', port,
      '--archive=' + path, '--db', source]);
    await exec('docker', ['exec', Docker, 'mongorestore', '--host', '127.0.0.1', '--port', port,
      '--archive=' + path, '--stopOnError', '--nsFrom', `${source}.*`, '--nsTo', `${destination}.*`]);
  } finally {
    await exec('docker', ['exec', Docker, 'rm', '-f', path]);
  }
}

async function main() {
  const started = performance.now();
  const live = root + '_fixture';
  const staging = root + '_staging';
  const restored = root + '_restored';
  const client = await new mongoose.mongo.MongoClient(uri(live), { serverSelectionTimeoutMS: 10000 }).connect();
  const options = { serverSelectionTimeoutMS: 10000 };
  try {
    const prior = await primary(client);
    process.env.ZOO_V2_ENABLED = process.env.ZOO_V2_TRADING = '1';
    const fixture = client.db(live);
    const values = Array.from({ length: fixtureCount }, (_, index) => {
      const ant = original.find(animal => animal.id === 'ant');
      const animal = original.filter(animal => animal.id !== 'ant')[index % (original.length - 1)];
      const ants = 4 + index % 8;
      return { _id: new mongoose.Types.ObjectId('69000000' + new mongoose.Types.ObjectId().toHexString().slice(8)),
        userId: owner(index), username: 'Synthetic player', rulesAcceptedVersion: 1, level: 15,
        balance: 100000 + index, boxes: index % 9, dailyStreak: index % 14, lang: index % 2 ? 'mm' : 'en',
        zoo: { [ant.name]: index % 2 ? String(ants) : ants, [animal.name]: 2, 'unknown legacy key': 1 },
        collectedAnimals: ['ant', animal.id], items: ['bow2'], itemUses: { bow2: index % 3 + 4 } };
    });
    await fixture.collection('users').insertMany(values);
    await fixture.collection('users').createIndex({ userId: 1 }, { unique: true });
    await fixture.collection('profiles').insertMany(values.slice(0, 160).map(({ userId }) => ({ userId, bio: 'Synthetic profile' })));
    await fixture.collection('quiz_profiles').insertMany(values.slice(0, 220).map(({ userId }) => ({ _id: userId, answered: 12, correct: 7 })));
    await snapshotCopy(client, live, staging);
    const stage = client.db(staging);
    const control = await cutover.prepare(stage);
    const migrationEnv = { PATH: process.env.PATH, ZOO_MIGRATION_URI: uri(staging), ZOO_MIGRATION_DB: staging };
    const runMigration = args => exec(process.execPath, ['scripts/zoo-migrate.js', ...args], { env: migrationEnv, maxBuffer: 8 * 1024 * 1024 });
    const dry = await runMigration([]);
    assert.match(dry.stderr, /written 0/);
    assert.equal(await stage.collection('users').countDocuments({ zooV2: { $exists: true } }), 0);
    const migrated = await runMigration(['--apply']);
    assert.match(migrated.stderr, new RegExp(`written ${fixtureCount}`));
    assert.match((await runMigration(['--apply'])).stderr, /written 0/);
    const users = await stage.collection('users').find().toArray();
    const byOwner = new Map(users.map(user => [user.userId, user]));
    for (const [index, original] of values.entries()) {
      const modern = byOwner.get(original.userId);
      assert.equal(modern.balance, original.balance);
      assert.equal(modern.boxes, original.boxes);
      assert.equal(modern.lang, original.lang);
      assert.equal(modern.zooV2.owned.ant, 4 + index % 8);
      assert.equal(modern.zooV2.equipped.clover.durability, index % 3 + 4);
      assert.equal(modern.zooV2.quarantine.length, 1);
    }
    await mongoose.connect(uri(staging), options);
    await User.init();
    await require('../models/LuckEvent').init();
    await initZoo();
    // Give only the two test accounts proven trading eligibility.
    await stage.collection('users').updateMany({ userId: { $in: [owner(0), owner(1)] } }, { $set: { 'zooV2.totalHunts': 100 } });
    await cutover.activate(stage, await cutover.checkpoint(stage));
    const listing = await trading.makeListing({ id: 'failover-list', actor: owner(0) }, 'market', { id: 'ant', quantity: 2 }, 100);

    const debit = { id: 'interrupted-after-write', actor: owner(1), kind: 'fixture-failover' };
    let writes = 0;
    let signalParked;
    let release;
    const parked = new Promise(resolve => { signalParked = resolve; });
    const ready = new Promise(resolve => { release = resolve; });
    const interrupted = playerOperation(debit, async (user, state, { session }) => {
      user.balance -= 83;
      if (++writes === 1) {
        await savePlayer(user, session);
        signalParked();
        await ready;
      }
      return { result: { balance: user.balance, animals: state.owned.ant }, burnedCoins: 83 };
    });
    const pending = interrupted.then(result => ({ result }), error => ({ error }));
    let replacement;
    const electionStarted = performance.now();
    try {
      await Promise.race([parked, pending.then(({ error }) => { throw error ?? new Error('Unexpected early commit'); })]);
      const node = await new mongoose.mongo.MongoClient(`mongodb://${prior}/admin?directConnection=true`, options).connect();
      try { await node.db('admin').command({ replSetStepDown: 45, force: true }); }
      catch (error) {
        if (!['MongoNetworkError', 'MongoServerError'].includes(error.name)) throw error;
      } finally { await node.close(); }
      for (let index = 0; index < 35; index++) {
        replacement = await primary(client).catch(() => null);
        if (replacement && replacement !== prior) break;
        await delay(200);
      }
      assert.ok(replacement && replacement !== prior, 'Expected a new primary after stepdown');
    } finally { release(); }
    const recovered = await pending;
    if (recovered.error) throw recovered.error;
    assert.ok(writes >= 2, 'The interrupted update must retry the transaction callback');
    assert.equal(recovered.result.balance, 99918);
    assert.equal(await Operation.countDocuments({ _id: debit.id }), 1);
    const retried = await playerOperation(debit, () => { throw new Error('Committed receipt failed to replay'); });
    assert.deepEqual(retried, recovered.result);
    const electionMs = performance.now() - electionStarted;
    await trading.purchase({ id: 'after-failover-market-buy', actor: owner(1) }, listing.id, 1);
    const beforeRestore = await Promise.all([owner(0), owner(1)].map(userId => User.findOne({ userId }).lean()));
    assert.deepEqual(beforeRestore.map(user => [user.balance, user.zooV2.owned.ant]), [[100095, 2], [99818, 6]]);

    await cutover.pause(stage, control.id);
    const checkpoint = await cutover.checkpoint(stage);
    await snapshotCopy(client, staging, restored);
    const candidate = client.db(restored);
    const proof = await cutover.verifyRestore(stage, candidate, checkpoint);
    assert.equal(proof.collections.users.count, fixtureCount);
    assert.equal(proof.collections.profiles.count, 160);
    assert.equal(proof.collections.quiz_profiles.count, 220);
    await cutover.activateRestored(stage, candidate, checkpoint);
    const held = await candidate.collection('animal_escrows').findOne({ _id: listing.id });
    assert.equal(held.terms.remaining, 1);
    for (const user of beforeRestore) {
      const row = await candidate.collection('users').findOne({ userId: user.userId });
      assert.equal(row.balance, user.balance);
      assert.deepEqual(row.zooV2.owned, user.zooV2.owned);
    }
    assert.equal((await cutover.control(stage)).phase, 'retired');
    assert.equal((await cutover.control(candidate)).phase, 'active');
    console.log(JSON.stringify({ syntheticAccounts: fixtureCount, profiles: 160, quizProfiles: 220, members: 3,
      prior, replacement, electionAndRecoveryMs: electionMs, transactionAttempts: writes,
      finalBalances: beforeRestore.map(user => user.balance), escrowAnimals: held.terms.remaining,
      verifiedCollections: Object.keys(proof.collections).length, elapsedMs: performance.now() - started }, null, 2));
  } finally {
    await mongoose.disconnect();
    for (const name of [restored, staging, live]) await client.db(name).dropDatabase();
    await client.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
