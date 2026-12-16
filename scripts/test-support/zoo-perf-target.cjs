'use strict';

const assert = require('node:assert/strict');

const databasePattern = /^zoo_perf_[a-f0-9]{12}$/;
const markerId = 'zoo-perf-synthetic-v1';
const localHost = '127.0.0.1:27029';
const localReplica = 'rsZooPerfLoad';
const blockedClusters = new Set(['keo.jckuhe6.mongodb.net', 'keozoostage.cd24wr2.mongodb.net']);
const scopedUser = /^zoo_perf_[a-z0-9_]{1,24}$/;

function targetFor({ mode, database, host, replica, secret, consent }) {
  assert.ok(databasePattern.test(database ?? ''), 'Invalid synthetic database name');
  if (['local', 'budget', 'kernel'].includes(mode)) {
    assert.ok(!secret && !host && !replica, 'Local tests use a fixed disposable loopback replica set');
    return { mode, database, replica: localReplica,
      uri: `mongodb://${localHost}/${database}?replicaSet=${localReplica}&directConnection=true` };
  }

  assert.equal(mode, 'hosted', 'Unknown performance test mode');
  assert.equal(consent, database, 'Explicit consent must match the synthetic database name');
  assert.ok(/^[a-z0-9-]+\.[a-z0-9]+\.mongodb\.net$/.test(host ?? '') && !blockedClusters.has(host),
    'Dedicated performance Atlas host required');
  assert.ok(/^[a-zA-Z0-9_-]{1,64}$/.test(replica ?? ''), 'Pinned performance replica set required');
  let address;
  try { address = new URL(secret); }
  catch { throw new Error('Invalid synthetic Atlas credential'); }
  assert.ok(address.protocol === 'mongodb+srv:' && address.hostname === host && address.pathname === `/${database}` &&
    !address.hash && !address.search && !address.port && scopedUser.test(address.username) && address.password,
  'Synthetic Atlas credential must use the pinned host, user and database, with no URI options');
  address.searchParams.set('tls', 'true');
  address.searchParams.set('authSource', 'admin');
  address.searchParams.set('replicaSet', replica);
  return { mode, database, replica, host, user: address.username, uri: address.toString() };
}

async function verifyTarget(db, target, { preparing = false } = {}) {
  assert.equal(db.databaseName, target.database, 'Synthetic database mismatch');
  const hello = await db.admin().command({ hello: 1 });
  assert.ok(hello.isWritablePrimary && hello.setName === target.replica, 'Synthetic replica identity mismatch');
  if (target.mode === 'hosted') {
    const { authInfo } = await db.command({ connectionStatus: 1 });
    assert.deepEqual(authInfo?.authenticatedUsers, [{ user: target.user, db: 'admin' }]);
    assert.deepEqual(authInfo?.authenticatedUserRoles, [{ role: 'readWrite', db: target.database }]);
  } else {
    assert.ok(hello.hosts?.length === 1 && hello.hosts[0] === 'localhost:27029', 'Disposable loopback replica required');
  }
  const proof = await db.collection('zoo_perf_provenance').findOne({ _id: markerId });
  if (preparing) {
    const entries = await db.listCollections({}, { nameOnly: true }).toArray();
    assert.ok(entries.every(entry => entry.name === 'zoo_perf_provenance') &&
      (!entries.length || await db.collection('zoo_perf_provenance').countDocuments() === 1),
    'Synthetic initialization refuses existing collections');
  }
  if (!proof && preparing && target.mode !== 'hosted') return false;
  assert.ok(proof?.purpose === 'synthetic-only' && proof.database === target.database &&
    proof.state === (preparing ? 'empty' : 'ready'), 'Synthetic provenance is missing or invalid');
  return true;
}

function fromEnvironment(env) {
  return targetFor({ mode: env.KEO_PERF_MODE, database: env.KEO_PERF_DATABASE, host: env.KEO_PERF_HOST,
    replica: env.KEO_PERF_REPLICA, secret: env.KEO_PERF_ATLAS_URI, consent: env.KEO_PERF_CONFIRM });
}

module.exports = { targetFor, verifyTarget, fromEnvironment, markerId };
