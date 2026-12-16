'use strict';

const { mongo: { MongoServerError } } = require('mongoose');
const cutover = require('../../utils/zoo/cutover');

class StagingError extends Error {}

const hosted = Object.freeze({
  database: 'zoo_stage_live',
  host: 'keozoostage.cd24wr2.mongodb.net',
  productionHost: 'keo.jckuhe6.mongodb.net',
  setName: 'atlas-xgd7yk-shard-0',
  user: 'zoo_stage_user',
});
const stamp = 'synthetic-zoo-staging-v1';
const cutoverId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const mongoSteps = new WeakMap();
// Server responses can contain arbitrary text. Only emit known public code names.
const mongoCodeNames = new Set([
  'AtlasError', 'AuthenticationFailed', 'BadValue', 'CommandNotFound', 'CommandNotSupported',
  'DuplicateKey', 'ExceededTimeLimit', 'HostUnreachable', 'IllegalOperation', 'Interrupted',
  'InvalidNamespace', 'InvalidOptions', 'LockTimeout', 'MaxTimeMSExpired', 'NamespaceExists',
  'NamespaceNotFound', 'NoSuchTransaction', 'NotWritablePrimary', 'OperationNotSupportedInTransaction',
  'PrimarySteppedDown', 'ReadConcernMajorityNotAvailableYet', 'SnapshotTooOld', 'SnapshotUnavailable',
  'TransactionExceededLifetimeLimitSeconds', 'TransactionTooLargeForCache', 'Unauthorized',
  'WriteConcernFailed', 'WriteConflict',
]);

async function hostedMongoStep(step, run) {
  try {
    return await run();
  } catch (error) {
    // Keep the original error for MongoDB transaction retries and concurrent-prepare recovery.
    if (error instanceof Error && !mongoSteps.has(error)) mongoSteps.set(error, step);
    throw error;
  }
}

function hostedMongoDiagnostic(error) {
  const step = mongoSteps.get(error);
  if (!step) return null;
  const visited = new Set();
  for (let cause = error; cause instanceof Error && !visited.has(cause); cause = cause.cause) {
    visited.add(cause);
    if (cause instanceof MongoServerError) {
      return { step, code: Number.isSafeInteger(cause.code) ? cause.code : null,
        codeName: mongoCodeNames.has(cause.codeName) ? cause.codeName : null };
    }
  }
  return { step, code: null, codeName: null };
}

function hostedTarget(environment) {
  if (environment.ZOO_STAGE_HOSTED_APPROVED !== '1') throw new StagingError('Hosted staging approval gate is closed');
  const port = Number(environment.PORT);
  if (environment.ZOO_STAGE_DB !== hosted.database || environment.ZOO_STAGE_MONGO_HOST !== hosted.host ||
      environment.ZOO_PRODUCTION_MONGO_HOST !== hosted.productionHost || environment.ZOO_STAGE_REPLICA !== hosted.setName ||
      !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new StagingError('Hosted staging requires the pinned separate Atlas host, database, replica identity and a valid PORT');
  }
  let address;
  try { address = new URL(environment.ZOO_STAGE_MONGO_URI); }
  catch { throw new StagingError('Supply the dedicated staging MongoDB SRV credential'); }

  const required = new Map([['tls', 'true'], ['authsource', 'admin'], ['replicaset', hosted.setName]]);
  const allowed = new Set(['retrywrites', 'w', 'appname', ...required.keys()]);
  const seen = new Set();
  const safe = [...address.searchParams].every(([key, value]) => {
    key = key.toLowerCase();
    if (!allowed.has(key) || seen.has(key)) return false;
    seen.add(key);
    return !required.has(key) || required.get(key) === value;
  });
  if (address.protocol !== 'mongodb+srv:' || address.hostname !== hosted.host || address.port ||
      address.pathname !== `/${hosted.database}` || address.username !== hosted.user ||
      !address.password || address.hash || !safe) {
    throw new StagingError('Hosted URI must target the pinned TLS SRV host, database, replica and staging user');
  }
  for (const [key, value] of required) {
    if (!seen.has(key)) address.searchParams.set(key, value);
  }
  return { ...hosted, port, uri: address.toString() };
}

function verifyHostedRoles(status, database) {
  const users = status?.authInfo?.authenticatedUsers;
  const roles = status?.authInfo?.authenticatedUserRoles;
  if (users?.length !== 1 || users[0].user !== hosted.user || users[0].db !== 'admin' || roles?.length !== 1 ||
      roles[0].db !== database || roles[0].role !== 'readWrite') {
    throw new StagingError('Hosted staging requires the pinned Atlas user with one readWrite role scoped to the staging database');
  }
}

function hostedApproval(action, environment) {
  if (action === 'prepare-hosted') {
    if (environment.ZOO_STAGE_HOSTED_INIT !== '1') throw new StagingError('Hosted staging initialization gate is closed');
    return {};
  }
  const id = environment.ZOO_STAGE_CUTOVER_ID;
  if (!cutoverId.test(id ?? '')) throw new StagingError('Hosted staging requires the recorded cutover ID');
  if (action === 'start-hosted-core') return { id };
  const value = environment.ZOO_STAGE_HOSTED_ACTIVATE_GENERATION ?? '';
  const generation = Number(value);
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(generation) || generation >= Number.MAX_SAFE_INTEGER) {
    throw new StagingError('Hosted activation requires the explicitly approved paused generation');
  }
  return { id, generation };
}

async function hostedState(db, session) {
  const proof = await hostedMongoStep('read-synthetic-provenance', () =>
    db.collection('zoo_stage_provenance').findOne({ _id: stamp }, { session }));
  const marker = await hostedMongoStep('read-cutover-marker', () => cutover.control(db, session));
  if (!proof && !marker) return null;
  if (!proof || !marker || marker.id !== proof.cutoverId || !cutoverId.test(marker.id) || marker.protocol !== 1 ||
      !['active', 'paused'].includes(marker.phase) || !Number.isSafeInteger(marker.generation) || marker.generation < 1) {
    throw new StagingError('Unrecognized synthetic staging provenance or cutover marker');
  }
  await hostedMongoStep('read-writer-fences', () => cutover.assertWriterFences(db, marker, session));
  return marker;
}

function readState(db) {
  return hostedMongoStep('read-staging-transaction', () => cutover.sessionTransaction(db, session => hostedState(db, session)));
}

async function initialize(db) {
  const existing = await readState(db);
  if (existing) return existing;
  if (await hostedMongoStep('list-staging-collections', () => db.listCollections({}, { nameOnly: true }).hasNext())) {
    // Another initializer may have committed since the first read.
    const initialized = await readState(db);
    if (initialized) return initialized;
    throw new StagingError('Hosted initialization requires an empty staging database; unrecognized collections were left untouched');
  }

  try {
    return await hostedMongoStep('initialize-staging-transaction', () => cutover.sessionTransaction(db, async session => {
      const initialized = await hostedState(db, session);
      if (initialized) return initialized;
      const marker = await hostedMongoStep('insert-cutover-and-fences', () => cutover.prepare(db, session));
      await hostedMongoStep('insert-synthetic-provenance', () => db.collection('zoo_stage_provenance')
        .insertOne({ _id: stamp, cutoverId: marker.id, createdAt: new Date() }, { session }));
      return marker;
    }));
  } catch (error) {
    // Concurrent collection creation can report a name or unique-key conflict.
    if (![48, 11000].includes(error.code)) throw error;
    const initialized = await readState(db);
    if (!initialized) throw error;
    return initialized;
  }
}

async function activate(db, marker, approval) {
  const alreadyActivated = state => state?.id === approval.id && state.phase === 'active' &&
    state.generation === approval.generation + 1;
  if (alreadyActivated(marker)) return marker;
  if (marker.phase !== 'paused' || marker.generation !== approval.generation) {
    throw new StagingError('Hosted activation approval does not match the current paused generation');
  }
  try {
    const checkpoint = await cutover.checkpoint(db);
    if (checkpoint.id !== approval.id || checkpoint.generation !== approval.generation) {
      throw new StagingError('Hosted activation approval does not match the current checkpoint');
    }
    return await cutover.activate(db, checkpoint);
  } catch (error) {
    const state = await readState(db);
    if (alreadyActivated(state)) return state;
    throw error;
  }
}

async function runHostedDatabase(client, target, action, approval) {
  await hostedMongoStep('replica-hello', async () => {
    const hello = await client.db('admin').command({ hello: 1 });
    if (hello.setName !== target.setName || !hello.isWritablePrimary) {
      throw new StagingError('Expected the pinned hosted staging replica-set primary');
    }
  });
  const db = client.db(target.database);
  await hostedMongoStep('connection-status', async () => {
    verifyHostedRoles(await db.command({ connectionStatus: 1 }), target.database);
  });
  if (action === 'prepare-hosted') return initialize(db);
  const marker = await readState(db);
  if (!marker || marker.id !== approval.id) throw new StagingError('Hosted cutover ID does not match recognized staging provenance');
  if (action === 'activate-hosted-core') return activate(db, marker, approval);
  await cutover.assertStartup(db, true, approval.id);
  return marker;
}

module.exports = { StagingError, hostedTarget, verifyHostedRoles, hostedApproval, runHostedDatabase,
  hostedMongoStep, hostedMongoDiagnostic };
