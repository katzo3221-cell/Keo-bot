'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { byId } = require('../../data/zoo/catalog');
const { mongo: { BSON: { EJSON } } } = require('mongoose');

const collectionName = 'zoo_cutover';
const protocol = 1;
const slots = 32;
const slotId = index => `writer:${index}`;

class CutoverError extends Error {
  constructor(code) {
    super(code);
    this.name = 'CutoverError';
    this.code = code;
  }
}

function check(value, code) {
  if (!value) throw new CutoverError(code);
}

function control(db, session) {
  return db.collection(collectionName).findOne({ _id: 'control' }, { session });
}

async function assertStartup(db, enabled, expectedId) {
  const marker = await control(db);
  if (!enabled) {
    check(!marker && !await db.collection('animal_transactions').findOne({}, { projection: { _id: 1 } }),
      'zoo-legacy-rollback-blocked');
    return;
  }
  check(expectedId && marker?.id === expectedId && marker.protocol === protocol && marker.phase === 'active',
    'zoo-activation-required');
}

async function readCommandPlayer(db, expectedId, players, userId, projection) {
  if (!expectedId) return null;
  const pipeline = [{ $match: { userId } }, { $limit: 1 }];
  if (projection) pipeline.push({ $project: projection });
  return db.collection(collectionName).aggregate([
    { $match: { _id: 'control', id: expectedId, protocol, phase: 'active' } },
    { $lookup: { from: players, as: 'player', pipeline } },
    { $project: { _id: 0, player: { $first: '$player' } } },
  ]).next();
}

async function sessionTransaction(db, run) {
  const session = db.client.startSession();
  try {
    return await session.withTransaction(() => run(session), { writeConcern: { w: 'majority' } });
  } finally {
    await session.endSession();
  }
}

async function prepare(db, session) {
  const gates = db.collection(collectionName);
  const run = async session => {
    const existing = await control(db, session);
    if (existing) {
      check(existing.protocol === protocol && existing.phase === 'paused', 'zoo-pause-required');
      return existing;
    }
    const marker = { _id: 'control', id: randomUUID(), protocol, phase: 'paused', generation: 1 };
    await gates.insertMany([marker, ...Array.from({ length: slots }, (_, i) =>
      ({ _id: slotId(i), id: marker.id, phase: 'paused', writes: 0 }))], { session });
    return marker;
  };
  return session ? run(session) : sessionTransaction(db, run);
}

async function assertWriterFences(db, marker, session) {
  const rows = await db.collection(collectionName).find({ _id: /^writer:/ }, { session }).toArray();
  const expected = new Set(Array.from({ length: slots }, (_, index) => slotId(index)));
  check(rows.length === slots && rows.every(row => expected.delete(row._id) && row.id === marker.id &&
    row.phase === marker.phase && Number.isSafeInteger(row.writes) && row.writes >= 0), 'zoo-fence-incomplete');
}

async function fenceWrite(db, actor, session, phase = 'active') {
  const index = createHash('sha256').update(String(actor)).digest()[0] % slots;
  const result = await db.collection(collectionName).updateOne({ _id: slotId(index), phase },
    { $inc: { writes: 1 } }, { session });
  check(result.matchedCount === 1, 'zoo-writes-paused');
}

async function transition(db, expected, to, { session, manifest } = {}) {
  const gates = db.collection(collectionName);
  const run = async session => {
    const from = to === 'paused' ? 'active' : 'paused';
    const marker = await control(db, session);
    check(marker?.id === expected && marker.protocol === protocol, 'zoo-cutover-mismatch');
    if (marker.phase === to && to === 'paused') return marker;
    check(marker.phase === from, 'zoo-cutover-state');
    if (to === 'active') {
      check(manifest && manifest.generation === marker.generation &&
        manifest.id === marker.id, 'zoo-checkpoint-mismatch');
      const fences = await gates.find({ id: expected, _id: /^writer:/ }, { session }).sort({ _id: 1 }).toArray();
      check(fenceDigest(fences) === manifest.fences, 'zoo-checkpoint-mismatch');
      check(!await db.collection('users').findOne({ 'zooV2.version': { $ne: 2 } }, { session, projection: { _id: 1 } }),
        'zoo-migration-incomplete');
    }
    // All buckets change in the same transaction, so a Zoo settlement either
    // commits before the pause or observes a paused bucket on retry.
    const result = await gates.updateMany({ id: expected, _id: /^writer:/, phase: from },
      { $set: { phase: to } }, { session });
    check(result.matchedCount === slots, 'zoo-fence-incomplete');
    const updated = await gates.findOneAndUpdate({ _id: 'control', id: expected, phase: from },
      { $set: { phase: to }, $inc: { generation: 1 } }, { session, returnDocument: 'after' });
    check(updated, 'zoo-cutover-state');
    return updated;
  };
  return session ? run(session) : sessionTransaction(db, run);
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

function hashRow(hash, row) {
  const value = JSON.stringify(canonical(EJSON.serialize(row, { relaxed: false })));
  hash.update(value).update('\n');
}

function fenceDigest(rows) {
  const hash = createHash('sha256');
  for (const row of rows) hashRow(hash, row);
  return hash.digest('hex');
}

async function fenceSnapshot(db, id) {
  const rows = await db.collection(collectionName).find({ id, _id: /^writer:/ }).sort({ _id: 1 }).toArray();
  check(rows.length === slots, 'zoo-fence-incomplete');
  return fenceDigest(rows);
}

async function checkpoint(db) {
  const marker = await control(db);
  check(marker?.protocol === protocol && marker.phase === 'paused', 'zoo-pause-required');
  const fences = await fenceSnapshot(db, marker.id);
  const collections = {};
  const entries = await db.listCollections().toArray();
  for (const entry of entries.filter(item => !item.name.startsWith('system.')).sort((a, b) => a.name.localeCompare(b.name))) {
    const collection = db.collection(entry.name);
    const hash = createHash('sha256');
    let count = 0;
    hashRow(hash, { type: entry.type, options: entry.options });
    if (entry.type !== 'view') {
      const indexes = await collection.indexes();
      for (const { ns: _namespace, key, ...index } of indexes.sort((a, b) => a.name.localeCompare(b.name))) {
        hashRow(hash, { ...index, key: Object.entries(key) });
      }
      for await (const row of collection.find({}, { promoteValues: false }).sort({ _id: 1 })) {
        // EJSON must receive the BSON numeric types rather than promoted JS numbers.
        hashRow(hash, row);
        count++;
      }
    }
    collections[entry.name] = { count, sha256: hash.digest('hex') };
  }
  const after = await control(db);
  check(after?.id === marker.id && after?.generation === marker.generation && after.phase === marker.phase,
    'zoo-checkpoint-raced');
  check(fences === await fenceSnapshot(db, marker.id), 'zoo-checkpoint-raced');
  return { protocol, id: marker.id, generation: marker.generation, fences, source: db.databaseName, collections };
}

function compareCheckpoint(expected, actual) {
  check(expected?.protocol === protocol && actual.id === expected.id &&
    actual.generation === expected.generation && actual.fences === expected.fences &&
    JSON.stringify(canonical(actual.collections)) === JSON.stringify(canonical(expected.collections)),
  'zoo-checkpoint-mismatch');
}

// The source is deliberately required for a restore. A pre-cutover backup and
// matching old manifest cannot authorize activation when the source has advanced.
async function verifyRestore(source, candidate, expected) {
  check(expected?.source === source.databaseName && source !== candidate &&
    (source.client !== candidate.client || source.databaseName !== candidate.databaseName),
  'zoo-authoritative-source-required');
  const current = await checkpoint(source);
  compareCheckpoint(expected, current);
  const restored = await checkpoint(candidate);
  compareCheckpoint(current, restored);
  return restored;
}

async function verifyEscrowReferences(db) {
  const serials = new Map();
  const holds = db.collection('animal_escrows').find({ status: 'open' });
  const users = db.collection('users');
  const checkBundle = (offer, holder, assets) => {
    check(assets && Number.isSafeInteger(assets.coins) && assets.coins >= 0 &&
      assets.animals && Array.isArray(assets.serials), 'zoo-escrow-reconciliation-required');
    for (const [id, amount] of Object.entries(assets.animals)) {
      check(Object.hasOwn(byId, id) && byId[id].kind !== 'unique' &&
        Number.isSafeInteger(amount) && amount > 0, 'zoo-escrow-reconciliation-required');
    }
    for (const serial of assets.serials) {
      check(typeof serial === 'string' && !serials.has(serial), 'zoo-escrow-reconciliation-required');
      serials.set(serial, { offer: offer._id, holder });
    }
  };
  for await (const offer of holds) {
    const { terms } = offer;
    check(['trade', 'market', 'auction'].includes(offer.kind) && terms &&
      Number.isFinite(+offer.expiresAt), 'zoo-escrow-reconciliation-required');
    const holders = new Set([offer.seller]);
    if (offer.kind === 'trade') {
      holders.add(offer.buyer);
      checkBundle(offer, offer.seller, terms.seller);
      checkBundle(offer, offer.buyer, terms.buyer);
    } else {
      check(terms.asset && Number.isSafeInteger(terms.remaining) && terms.remaining > 0 &&
        Number.isSafeInteger(terms.unit) && terms.unit > 0, 'zoo-escrow-reconciliation-required');
      const { serial, id } = terms.asset;
      check(serial ? terms.remaining === 1 && id == null : typeof id === 'string',
        'zoo-escrow-reconciliation-required');
      checkBundle(offer, offer.seller, { coins: 0, animals: serial ? {} : { [id]: terms.remaining },
        serials: serial ? [serial] : [] });
      if (terms.bid) {
        check(offer.kind === 'auction' && terms.bid.bidder !== offer.seller && Number.isSafeInteger(terms.bid.coins) &&
          terms.bid.coins > 0, 'zoo-escrow-reconciliation-required');
        holders.add(terms.bid.bidder);
      }
    }
    check(!holders.has(undefined) && !holders.has(null) &&
      await users.countDocuments({ userId: { $in: [...holders] }, 'zooV2.version': 2 }) === holders.size,
    'zoo-escrow-reconciliation-required');
  }
  for await (const instance of db.collection('unique_instances').find({ escrow: { $type: 'string' } })) {
    const expected = serials.get(instance._id);
    check(expected?.holder === instance.owner && expected.offer === instance.escrow,
      'zoo-escrow-reconciliation-required');
    serials.delete(instance._id);
  }
  check(!serials.size, 'zoo-escrow-reconciliation-required');
}

async function activate(db, expected) {
  check(expected?.source === db.databaseName, 'zoo-authoritative-source-required');
  compareCheckpoint(expected, await checkpoint(db));
  await verifyEscrowReferences(db);
  return transition(db, expected.id, 'active', { manifest: expected });
}

async function activateRestored(source, candidate, expected) {
  // A handoff must retire the previous writer and enable the candidate in one
  // transaction. Cross-cluster handoff cannot offer this guarantee.
  check(source.client === candidate.client, 'zoo-atomic-handoff-required');
  check(expected?.source === source.databaseName && source.databaseName !== candidate.databaseName,
    'zoo-authoritative-source-required');
  const witness = createHash('sha256');
  hashRow(witness, expected);
  const handoff = { target: candidate.databaseName, generation: expected.generation, manifest: witness.digest('hex') };
  const prior = await control(source);
  if (prior?.phase === 'retired' && prior.id === expected.id &&
      JSON.stringify(prior.handoff) === JSON.stringify(handoff)) {
    const moved = await control(candidate);
    check(moved?.id === expected.id, 'zoo-checkpoint-mismatch');
    return moved;
  }

  const manifest = await verifyRestore(source, candidate, expected);
  await verifyEscrowReferences(candidate);
  return sessionTransaction(source, async session => {
    const gates = source.collection(collectionName);
    const marker = await control(source, session);
    check(marker?.id === expected.id && marker.phase === 'paused' && marker.generation === expected.generation,
      'zoo-checkpoint-mismatch');
    const rows = await gates.find({ id: expected.id, _id: /^writer:/ }, { session }).sort({ _id: 1 }).toArray();
    check(fenceDigest(rows) === expected.fences, 'zoo-checkpoint-mismatch');
    const retired = await gates.updateMany({ id: expected.id, _id: /^writer:/, phase: 'paused' },
      { $set: { phase: 'retired' } }, { session });
    check(retired.matchedCount === slots, 'zoo-fence-incomplete');
    await gates.updateOne({ _id: 'control', id: expected.id, phase: 'paused' },
      { $set: { phase: 'retired', handoff }, $inc: { generation: 1 } }, { session });
    return transition(candidate, expected.id, 'active', { manifest, session });
  });
}

module.exports = { CutoverError, assertStartup, assertWriterFences, readCommandPlayer, control, prepare, fenceWrite, sessionTransaction, checkpoint,
  pause: (db, id) => transition(db, id, 'paused'), verifyRestore, verifyEscrowReferences, activate, activateRestored };
