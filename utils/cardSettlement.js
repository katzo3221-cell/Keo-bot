'use strict';

const { isDeepStrictEqual } = require('node:util');
const { control, fenceWrite, CutoverError } = require('./zoo/cutover');

const collectionName = 'card_game_settlements';
const MAX = Number.MAX_SAFE_INTEGER;
const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 100;

async function initCardSettlements(db) {
  // Create before gameplay begins; the default unique _id index is the receipt fence.
  try { await db.createCollection(collectionName); }
  catch (error) { if (error.code !== 48) throw error; }
}

function normalize(input) {
  const { id, kind, actor, mode, bet, net, winnerId, loserId, opponent } = input;
  if (!validId(id) || !validId(actor) || !['bj', 'skm'].includes(kind) ||
      !Number.isSafeInteger(bet) || bet <= 0) throw new RangeError('Invalid card settlement');
  const request = { kind, actor, mode, bet };
  if (mode === 'solo' && Number.isSafeInteger(net) && net >= -bet) return { ...request, net };
  if (mode === 'pvp' && validId(winnerId) && validId(loserId) && winnerId !== loserId &&
      [winnerId, loserId].includes(actor)) return { ...request, winnerId, loserId };
  if (mode === 'draw' && validId(opponent) && opponent !== actor) return { ...request, opponent };
  throw new RangeError('Invalid card settlement');
}

function replay(receipt, request) {
  if (!isDeepStrictEqual(receipt.request, request) || typeof receipt.settled !== 'boolean') {
    throw new CutoverError('card-operation-conflict');
  }
  return receipt.settled;
}

async function lookupCardReceipt(User, id, actor, kind) {
  if (!validId(id) || !validId(actor) || !['bj', 'skm'].includes(kind)) throw new RangeError('Invalid card settlement');
  const prior = await User.db.db.collection(collectionName).findOne({ _id: 'card:' + id },
    { readConcern: { level: 'majority' } });
  if (!prior) return null;
  if (prior.request?.actor !== actor || prior.request?.kind !== kind || typeof prior.settled !== 'boolean') {
    throw new CutoverError('card-operation-conflict');
  }
  return { settled: prior.settled };
}

const pendingSettlements = new Set();

function settleCard(User, input) {
  const pending = executeSettlement(User, input);
  pendingSettlements.add(pending);
  const done = () => pendingSettlements.delete(pending);
  pending.then(done, done);
  return pending;
}

function hasPendingSettlement() {
  return pendingSettlements.size !== 0;
}

async function executeSettlement(User, input) {
  const request = normalize(input);
  const id = 'card:' + input.id; // Stable original Discord command ID, not a new round/retry UUID.
  const db = User.db.db;
  const receipts = db.collection(collectionName);
  const { actor, mode, bet } = request;
  const core = process.env.ZOO_V2_ENABLED === '1';
  const expectedCutover = process.env.ZOO_CUTOVER_ID;
  const changes = mode === 'solo' ? [[actor, request.net]] :
    mode === 'pvp' ? [[request.loserId, -bet], [request.winnerId, bet]] : [];
  const participants = [...new Set(mode === 'draw' ? [actor, request.opponent] : changes.map(([uid]) => uid))].sort();
  try {
    return await User.db.transaction(async session => {
      const prior = await receipts.findOne({ _id: id }, { session });
      if (prior) return replay(prior, request);
      const marker = await control(db, session);
      if (core) {
        if (!expectedCutover || marker?.id !== expectedCutover || marker.phase !== 'active') {
          throw new CutoverError('zoo-writes-paused');
        }
        for (const uid of participants) await fenceWrite(db, uid, session);
      } else if (marker) {
        // V1 has no active writer buckets before cutover. The old process
        // must still be stopped and drained before prepare (see runbook).
        throw new CutoverError('zoo-legacy-rollback-blocked');
      }
      const balances = [];
      for (const [uid, delta] of changes) {
        const player = await User.findOne({ userId: uid }).session(session).lean();
        const balance = player?.balance;
        if (!player || player.isBanned || (core && player.zooV2?.version !== 2) ||
            !Number.isSafeInteger(balance) || balance < bet || balance > MAX - Math.max(delta, 0)) {
          // Terminal rejection is also durable; a later deposit cannot replay the old wager.
          await receipts.insertOne({ _id: id, request, settled: false, at: new Date() }, { session });
          return false;
        }
        balances.push([uid, delta, balance]);
      }
      for (const [uid, delta, balance] of balances) {
        const result = await User.updateOne({ userId: uid, isBanned: { $ne: true }, balance,
          ...(core && { 'zooV2.version': 2 }) }, { $inc: { balance: delta } }, { session });
        if (result.matchedCount !== 1) throw new CutoverError('card-settlement-conflict');
      }
      await receipts.insertOne({ _id: id, request, settled: true, at: new Date() }, { session });
      return true;
    }, { writeConcern: { w: 'majority' } });
  } catch (error) {
    // An uncertain commit or duplicate-key race must never be followed by a
    // compensating write. Return only a corroborating majority-visible receipt.
    const prior = await receipts.findOne({ _id: id }, { readConcern: { level: 'majority' } }).catch(() => null);
    if (prior) return replay(prior, request);
    throw error;
  }
}

module.exports = { initCardSettlements, lookupCardReceipt, settleCard, hasPendingSettlement, collectionName };
