'use strict';

const { config } = require('../../data/zoo/config');
const { unique } = require('../../data/zoo/catalog');
const { UniqueSeason, UniqueInstance, UniqueHistory } = require('../../models/ZooUnique');
const { requireZoo, discover, playerOperation, teamReserved } = require('./store');
const { weighted } = require('./random');
const { isAuthorized } = require('../authorization');
const { finalEnabled } = require('./finalRules');
const { discoveredActive, unlockedZones, safeAdd } = require('./rules');

const seasonId = config.unique.season;
const dayMs = 86400000;
const myanmarOffset = 23400000;
const myanmarDay = date => new Date(Number(date) + myanmarOffset).toISOString().slice(0, 10);

function myanmarWeek(date) {
  const day = new Date(Number(date) + myanmarOffset);
  return new Date(+day - ((day.getUTCDay() + 6) % 7) * dayMs).toISOString().slice(0, 10);
}

function eligible(user, zoo) {
  return isAuthorized(user) && !user.isBanned && unlockedZones(user.level, discoveredActive(zoo).length).some(zone => zone.id === '10');
}

async function initializeSeason(startsAt, endsAt) {
  requireZoo(Number.isFinite(+startsAt) && Number.isFinite(+endsAt) &&
    +endsAt - +startsAt >= config.unique.minimumDuration, 'invalid-season');
  await UniqueSeason.updateOne({ _id: seasonId }, { $setOnInsert: { startsAt, endsAt, counts: {} } }, { upsert: true });
}

async function mint(user, zoo, context, method, operation, { speciesId, earnedAt, seasonId: requestedSeason } = {}) {
  requireZoo(config.unique.methods.includes(method) &&
    (['hunt', 'shard'].includes(method) || finalEnabled()), 'mint-method-disabled');
  requireZoo(eligible(user, zoo), 'unique-locked');
  const { session, at, rng, now } = context;
  const qualification = earnedAt ?? now();
  const season = await UniqueSeason.findOne({
    _id: requestedSeason ?? seasonId, startsAt: { $lte: qualification }, endsAt: { $gt: qualification },
  }).session(session);
  if (!season) return null;
  if (method !== 'hunt' && await UniqueInstance.exists({ season: season.id, originalOwner: user.userId, method }).session(session)) {
    return null;
  }
  const counts = season.counts ??= {};
  const pool = config.unique.methods.indexOf(method);
  for (const [id, history] of Object.entries(counts)) {
    requireZoo(Object.hasOwn(config.allocations, id) && history && Object.entries(history).every(([source, quantity]) =>
      Number.isSafeInteger(quantity) && quantity >= 0 && quantity <= config.allocations[id][config.unique.methods.indexOf(source)]),
    'unique-allocation-invalid');
  }
  const remaining = unique.map(({ id }) =>
    speciesId && speciesId !== id ? 0 : config.allocations[id][pool] - (counts[id]?.[method] ?? 0));
  if (remaining.every(quantity => quantity === 0)) return null;
  if (!earnedAt) context.expectBefore(season.endsAt, 'mint-unavailable');
  const { id } = unique[weighted(remaining, rng)];
  const history = counts[id] ??= {};
  const serial = Object.values(history).reduce(safeAdd, 0) + 1;
  history[method] = safeAdd(history[method] ?? 0, 1);
  season.markModified('counts');
  await season.save({ session });
  const instanceId = `${season.id}:${id}:${String(serial).padStart(3, '0')}`;
  await UniqueInstance.create([{
    _id: instanceId, speciesId: id, season: season.id, serial, owner: user.userId,
    originalOwner: user.userId, method, mintedAt: at,
  }], { session });
  await UniqueHistory.create([{ instanceId, from: null, to: user.userId, at, operation }], { session });
  discover(zoo, id, method, at);
  return { id: instanceId, speciesId: id, serial };
}

async function craft(action) {
  return playerOperation({ ...action, kind: 'unique-craft' }, async (user, zoo, context) => {
    requireZoo(zoo.shards >= config.unique.craftCost, 'insufficient-shards');
    requireZoo(!await UniqueInstance.exists({ season: seasonId, originalOwner: user.userId, method: 'shard' })
      .session(context.session), 'already-crafted');
    const result = await mint(user, zoo, context, 'shard', action.id);
    requireZoo(result, 'mint-unavailable');
    zoo.shards = safeAdd(zoo.shards, -config.unique.craftCost);
    return { result };
  });
}

function dailyTasks(zoo, at) {
  const day = myanmarDay(at);
  if (zoo.shardTasks?.day !== day) zoo.shardTasks = { day, hunts: 0, pve: 0, boss: 0, claims: [], awarded: 0 };
  if (finalEnabled() && zoo.shardTasks.rules !== 2) {
    Object.assign(zoo.shardTasks, { rules: 2, hunts: 0, pve: 0, boss: 0 });
  }
  return zoo.shardTasks;
}

function progress(zoo, at, key) {
  const tasks = dailyTasks(zoo, at);
  tasks[key] = safeAdd(tasks[key] ?? 0, 1);
}

async function claimTask(action, key) {
  const thresholds = { hunts: 50, pve: 5, ...(finalEnabled() ? { boss: 1 } : {}) };
  return playerOperation({ ...action, kind: 'shard-task' }, (user, zoo, context) => {
    const at = context.now();
    requireZoo(eligible(user, zoo), 'unique-locked');
    const dayEnd = new Date(+new Date(`${myanmarDay(at)}T00:00:00+06:30`) + dayMs);
    context.expectBefore(dayEnd, 'task-unavailable');
    const tasks = dailyTasks(zoo, at);
    requireZoo(Object.hasOwn(thresholds, key) && tasks[key] >= thresholds[key] &&
      !tasks.claims.includes(key) && tasks.awarded + 10 <= config.unique.dayCap, 'task-unavailable');
    tasks.claims.push(key);
    tasks.awarded += 10;
    zoo.shards = safeAdd(zoo.shards, 10);
    return { result: { shards: 10 } };
  });
}

async function takeSerial(user, zoo, instanceId, escrow, session, at) {
  requireZoo(!teamReserved(zoo, instanceId, at), 'protected-quantity');
  const hold = await UniqueInstance.updateOne({ _id: instanceId, owner: user.userId, escrow: null },
    { $set: { escrow } }, { session });
  requireZoo(hold.modifiedCount === 1, 'serial-unavailable');
}

async function releaseSerial(instanceId, from, to, escrow, operation, context) {
  const { session, at } = context;
  const instance = await UniqueInstance.findOneAndUpdate({ _id: instanceId, owner: from, escrow },
    { $set: { owner: to.userId, escrow: null } }, { session, returnDocument: 'after' });
  requireZoo(instance, 'serial-unavailable');
  if (from !== to.userId) {
    discover(to.zooV2, instance.speciesId, 'trade', at);
    await UniqueHistory.create([{ instanceId, from, to: to.userId, at, operation }], { session });
  }
}

module.exports = { eligible, initializeSeason, mint, craft, myanmarDay, myanmarWeek, dailyTasks, progress, claimTask,
  takeSerial, releaseSerial };
