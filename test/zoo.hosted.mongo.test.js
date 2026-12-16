'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { mongo: { MongoClient, MongoServerError } } = require('mongoose');
const { runHostedDatabase, hostedMongoDiagnostic } = require('../scripts/staging/zoo-hosted-db');
const cutover = require('../utils/zoo/cutover');

const uri = process.env.ZOO_TEST_MONGO_URI;
const allowed = /^mongodb:\/\/(?:127\.0\.0\.1|localhost):27017\/zoo_v2_test\?replicaSet=rs0(?:&directConnection=true)?$/.test(uri ?? '');
if (uri && !allowed) throw new Error('Hosted staging regression requires an isolated local replica set');

test('hosted initialization, explicit activation and an intentional pause survive restarts', { skip: !allowed }, async t => {
  const adminClient = await new MongoClient(uri).connect();
  const admin = adminClient.db('admin');
  const database = `zoo_v2_test_hosted_${randomUUID().replaceAll('-', '')}`;
  const db = adminClient.db(database);
  const user = 'zoo_stage_user';
  const password = randomUUID();
  const target = { database, setName: 'rs0' };
  t.after(async () => {
    try {
      await db.dropDatabase();
      await admin.command({ dropUser: user });
    } finally {
      await adminClient.close();
    }
  });
  await admin.command({ createUser: user, pwd: password, roles: [{ db: database, role: 'readWrite' }] });
  async function run(action, approval = {}, { failProvenance = false } = {}) {
    const client = await new MongoClient(uri, { auth: { username: user, password }, authSource: 'admin' }).connect();
    try {
      const connection = failProvenance ? {
        db(name) {
          const selected = client.db(name);
          if (name !== database) return selected;
          const collection = selected.collection.bind(selected);
          selected.collection = (name, options) => {
            const handle = collection(name, options);
            if (name === 'zoo_stage_provenance') handle.insertOne = async () => {
              throw new MongoServerError({ code: 263, codeName: 'OperationNotSupportedInTransaction', errmsg: 'fixture response' });
            };
            return handle;
          };
          return selected;
        },
      } : client;
      return await runHostedDatabase(connection, target, action, approval);
    } finally {
      await client.close();
    }
  }

  await db.collection('unknown').insertOne({ synthetic: 'unrecognized' });
  await assert.rejects(run('prepare-hosted'), /empty staging database/);
  assert.deepEqual((await db.listCollections().toArray()).map(entry => entry.name), ['unknown']);
  await db.dropCollection('unknown');

  await assert.rejects(run('prepare-hosted', {}, { failProvenance: true }), error => {
    assert.deepEqual(hostedMongoDiagnostic(error), { step: 'insert-synthetic-provenance', code: 263,
      codeName: 'OperationNotSupportedInTransaction' });
    return true;
  });
  assert.equal(await cutover.control(db), null);
  assert.equal(await db.listCollections().hasNext(), false);
  const [prepared, concurrent] = await Promise.all([run('prepare-hosted'), run('prepare-hosted')]);
  assert.deepEqual(concurrent, prepared);

  assert.equal(prepared.phase, 'paused');
  assert.equal(prepared.generation, 1);
  const provenance = await db.collection('zoo_stage_provenance').findOne({ _id: 'synthetic-zoo-staging-v1' });
  assert.equal(provenance.cutoverId, prepared.id);
  const gates = db.collection('zoo_cutover');
  const writers = { _id: /^writer:/, id: prepared.id };
  assert.equal(await gates.countDocuments({ ...writers, phase: 'paused', writes: 0 }), 32);
  assert.deepEqual(await run('prepare-hosted'), prepared);
  await assert.rejects(run('start-hosted-core', { id: prepared.id }), { code: 'zoo-activation-required' });
  await assert.rejects(run('activate-hosted-core', { id: randomUUID(), generation: 1 }), /cutover ID/);

  const approval = { id: prepared.id, generation: prepared.generation };
  const active = await run('activate-hosted-core', approval);
  assert.equal(active.phase, 'active');
  assert.deepEqual(await run('activate-hosted-core', approval), active);
  assert.deepEqual(await run('prepare-hosted'), active);
  assert.deepEqual(await run('start-hosted-core', { id: prepared.id }), active);
  assert.equal(await gates.countDocuments({ ...writers, phase: 'active' }), 32);

  await cutover.sessionTransaction(db, session => cutover.fenceWrite(db, 'synthetic-test-writer', session));
  const paused = await cutover.pause(db, active.id);
  assert.deepEqual(await run('prepare-hosted'), paused);
  await assert.rejects(run('activate-hosted-core', approval), /current paused generation/);
  await assert.rejects(run('start-hosted-core', { id: prepared.id }), { code: 'zoo-activation-required' });
  assert.deepEqual(await cutover.control(db), paused);
  assert.deepEqual(await db.collection('zoo_stage_provenance').findOne({ _id: provenance._id }), provenance);
  assert.equal(await gates.countDocuments({ ...writers, phase: 'paused' }), 32);
  assert.equal(await gates.countDocuments({ ...writers, writes: 1 }), 1);

  await gates.deleteOne({ _id: 'writer:7' });
  await assert.rejects(run('prepare-hosted'), { code: 'zoo-fence-incomplete' });
  assert.equal(await gates.countDocuments(writers), 31);
});
