'use strict';

const { User } = require('../../models/User');
const Operation = require('../../models/ZooOperation');
const { isAuthorized } = require('../authorization');
const { isOwner } = require('../helpers');
const { VERSION, summarizeState } = require('./migration');
const { fenceWrite } = require('./cutover');
const { seed, generator } = require('./random');
const { safeAdd } = require('./rules');
const { byId } = require('../../data/zoo/catalog');
const { transactionTelemetry } = require('./telemetry');

const reportableRejections = new Set(['invalid-counterparty', 'serial-unavailable', 'stale-offer', 'operation-conflict']);
const lastRejection = new Map();

function recordRejection(code) {
  if (!reportableRejections.has(code)) return;
  const now = Date.now();
  if (now - (lastRejection.get(code) ?? 0) < 60000) return;
  lastRejection.set(code, now);
  console.warn('[Zoo] Settlement rejected', { code });
}

class ZooError extends Error {
  constructor(code) {
    super(code);
    this.name = 'ZooError';
    this.code = code;
  }
}

function requireZoo(condition, code) {
  if (!condition) throw new ZooError(code);
}

function stateOf(user) {
  requireZoo(user?.zooV2?.version === VERSION, 'migration-required');
  const state = user.zooV2;
  // The existing User schema minimizes empty objects on insert.
  for (const key of ['owned', 'discoveries', 'equipment', 'equipped', 'locks', 'targets']) state[key] ??= {};
  return state;
}

async function loadPlayer(userId, session) {
  const user = await User.findOne({ userId }).session(session);
  requireZoo(isAuthorized(user) && (!user.isBanned || isOwner(userId)), 'account-unavailable');
  stateOf(user);
  return user;
}

function syncPlayer(user) {
  const zoo = stateOf(user);
  Object.assign(user, summarizeState(zoo));
  user.markModified('zooV2');
}

async function savePlayer(user, session, context) {
  safeAdd(user.balance, 0);
  safeAdd(user.boxes, 0);
  if (context && require('./finalRules').finalEnabled()) {
    await require('./uniqueActivities').achievements(user, context);
  }
  syncPlayer(user);
  await user.save({ session });
}

function recordMatches(row, actor, kind) {
  requireZoo(row.actor === actor && row.kind === kind, 'operation-conflict');
  return row.result;
}

// Random inputs and the command timestamp are fixed across driver transaction retries.
async function readReceipt(id, actor, kind) {
  const prior = await Operation.findById(id).lean();
  return prior ? recordMatches(prior, actor, kind) : null;
}

async function transact({ id, actor, kind, at, clock = Date.now, entropy = seed() }, execute) {
  at ??= new Date(clock());
  const now = () => new Date(Math.max(+at, clock()));
  requireZoo(typeof id === 'string' && id.length > 0 && id.length <= 160, 'invalid-operation');
  const measured = transactionTelemetry.hasSubscribers;
  const started = measured ? performance.now() : 0;
  let attempts = 0;
  let rejected = false;
  try {
    return await User.db.transaction(async session => {
      attempts++;
      const prior = await Operation.findById(id).session(session).lean();
      if (prior) return recordMatches(prior, actor, kind);
      await fenceWrite(User.db.db, actor, session);
      const deadlines = [];
      const expectBefore = (until, code) => {
        requireZoo(+now() < +until, code);
        deadlines.push([until, code]);
      };
      const outcome = await execute({ session, at, now, expectBefore, rng: generator(entropy), entropy, operation: id });
      const { result, mintedCoins = 0, burnedCoins = 0, volume = 0 } = outcome;
      for (const amount of [mintedCoins, burnedCoins, volume]) safeAdd(amount, 0);
      await Operation.create([{ _id: id, actor, kind, at, result, mintedCoins, burnedCoins, volume }], { session });
      for (const [until, code] of deadlines) requireZoo(+now() < +until, code);
      return result;
    });
  } catch (error) {
    rejected = true;
    recordRejection(error?.code);
    if (error?.code !== 11000) throw error;
    const prior = await Operation.findById(id).lean();
    if (!prior) throw error;
    return recordMatches(prior, actor, kind);
  } finally {
    if (measured) transactionTelemetry.publish({ durationMs: performance.now() - started,
      retries: Math.max(0, attempts - 1), rejected });
  }
}

async function playerOperation(action, execute) {
  return transact(action, async context => {
    const user = await loadPlayer(action.actor, context.session);
    const outcome = await execute(user, stateOf(user), context);
    await savePlayer(user, context.session, context);
    return outcome;
  });
}

function discover(zoo, id, source, at) {
  if (Object.hasOwn(zoo.discoveries, id)) return false;
  zoo.discoveries[id] = { source, at };
  return true;
}

function receive(zoo, id, quantity, source, at) {
  requireZoo(Object.hasOwn(byId, id) && byId[id].kind !== 'unique', 'invalid-species');
  zoo.owned[id] = safeAdd(zoo.owned[id] ?? 0, quantity);
  return discover(zoo, id, source, at);
}

function teamReserved(zoo, id, at = new Date()) {
  return zoo.team.includes(id) ||
    Object.values(zoo.eventReservations ?? {}).some(record => +record.until > +at && record.entries.includes(id));
}

function remove(zoo, id, quantity, keep = 0, at) {
  const reserved = Math.max(zoo.locks[id] ?? 0, teamReserved(zoo, id, at) ? 1 : 0, keep);
  const total = zoo.owned[id] ?? 0;
  requireZoo(Number.isSafeInteger(quantity) && quantity > 0 && total - reserved >= quantity, 'protected-quantity');
  if (total === quantity) delete zoo.owned[id];
  else zoo.owned[id] = total - quantity;
}

module.exports = { Operation, ZooError, requireZoo, stateOf, loadPlayer, savePlayer, transact, readReceipt,
  playerOperation, discover, receive, remove, teamReserved };
