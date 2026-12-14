'use strict';

const { User } = require('../../models/User');
const Operation = require('../../models/ZooOperation');
const { isAuthorized } = require('../authorization');
const { isOwner } = require('../helpers');
const { VERSION } = require('./migration');
const { seed, generator } = require('./random');
const { safeAdd, safeProduct } = require('./rules');
const { byId } = require('../../data/zoo/catalog');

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
  user.zooCount = Object.values(zoo.owned).reduce(safeAdd, 0);
  user.zooValue = Object.entries(zoo.owned).reduce((sum, [id, quantity]) =>
    safeAdd(sum, safeProduct(quantity, byId[id].price)), 0);
  user.collectedCount = Object.keys(zoo.discoveries).filter(id => byId[id]?.kind === 'active').length;
  user.markModified('zooV2');
}

async function savePlayer(user, session) {
  safeAdd(user.balance, 0);
  safeAdd(user.boxes, 0);
  syncPlayer(user);
  await user.save({ session });
}

function recordMatches(row, actor, kind) {
  requireZoo(row.actor === actor && row.kind === kind, 'operation-conflict');
  return row.result;
}

// Random inputs and the command timestamp are fixed across driver transaction retries.
async function transact({ id, actor, kind, at = new Date(), entropy = seed() }, execute) {
  requireZoo(typeof id === 'string' && id.length > 0 && id.length <= 160, 'invalid-operation');
  try {
    return await User.db.transaction(async session => {
      const prior = await Operation.findById(id).session(session).lean();
      if (prior) return recordMatches(prior, actor, kind);
      const outcome = await execute({ session, at, rng: generator(entropy), entropy });
      const { result, mintedCoins = 0, burnedCoins = 0, volume = 0 } = outcome;
      for (const amount of [mintedCoins, burnedCoins, volume]) safeAdd(amount, 0);
      await Operation.create([{ _id: id, actor, kind, at, result, mintedCoins, burnedCoins, volume }], { session });
      return result;
    });
  } catch (error) {
    if (error?.code !== 11000) throw error;
    const prior = await Operation.findById(id).lean();
    if (!prior) throw error;
    return recordMatches(prior, actor, kind);
  }
}

async function playerOperation(action, execute) {
  return transact(action, async context => {
    const user = await loadPlayer(action.actor, context.session);
    const outcome = await execute(user, stateOf(user), context);
    await savePlayer(user, context.session);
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

module.exports = { Operation, ZooError, requireZoo, stateOf, loadPlayer, savePlayer, transact,
  playerOperation, discover, receive, remove, teamReserved };
