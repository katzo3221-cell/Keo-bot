'use strict';

const { User, addBattleExpReward } = require('../../models/User');
const { BossEvent, BossPlayer } = require('../../models/ZooEvents');
const { requireZoo, transact, playerOperation, stateOf, savePlayer } = require('./store');
const { config } = require('../../data/zoo/config');
const { byId } = require('../../data/zoo/catalog');
const { rules, dayMs, dayStart, featureEnabled } = require('./finalRules');
const { myanmarDay, myanmarWeek, eligible, progress } = require('./unique');
const { teamIds, persist, daily, battleCrate } = require('./battleService');
const { simulate, bossStats, stats } = require('./battle');
const { safeAdd, safeProduct } = require('./rules');

const boss = rules.boss;

function periodWindow(period, time) {
  requireZoo(period === 'daily' || period === 'weekly', 'invalid-event');
  const weekly = period === 'weekly';
  const day = weekly ? myanmarWeek(time) : myanmarDay(time);
  const startsAt = dayStart(day);
  return { _id: `${period}:${day}`, period, startsAt, endsAt: new Date(+startsAt + (weekly ? 7 : 1) * dayMs) };
}

const bossPeriodId = (period, time) => periodWindow(period, time)._id;

async function createWeek(window, { at = new Date(), clock = Date.now } = {}) {
  return transact({ id: `${window._id}:create`, actor: 'zoo:world-boss', kind: 'world-boss-create', at, clock }, async ({ session, now }) => {
    requireZoo(+now() >= +window.startsAt, 'boss-unavailable');
    const existing = await BossEvent.findById(window._id).session(session);
    if (existing) return { result: { id: existing.id } };
    const previous = await BossEvent.findOne({ period: 'weekly', rulesApproved: true, startsAt: { $lt: window.startsAt } })
      .sort({ startsAt: -1 }).select('_id startsAt').session(session).lean();
    let population = 0;
    if (previous && +previous.startsAt === +window.startsAt - 7 * dayMs) {
      population = await BossPlayer.countDocuments({ event: previous._id, qualified: true }).session(session);
    } else if (!previous) {
      const activity = { $gte: new Date(+window.startsAt - 14 * dayMs), $lt: window.startsAt };
      const [active] = await User.aggregate([
        { $match: { battleLevel: { $gte: boss.weeklyLevel }, rulesAcceptedVersion: { $gte: 1 },
          isBanned: { $ne: true }, 'zooV2.version': 2 } },
        { $lookup: { from: 'animal_transactions', localField: 'userId', foreignField: 'actor', as: 'hunts',
          pipeline: [{ $match: { at: activity, kind: 'hunt' } }, { $limit: 1 }, { $project: { _id: 1 } }] } },
        { $lookup: { from: 'battle_records', localField: 'userId', foreignField: 'players', as: 'battles',
          pipeline: [{ $match: { at: activity, mode: { $nin: ['training', 'tournament'] } } }, { $limit: 1 }, { $project: { _id: 1 } }] } },
        { $match: { $or: [{ 'hunts.0': { $exists: true } }, { 'battles.0': { $exists: true } }] } },
        { $count: 'population' },
      ]).session(session);
      population = active?.population ?? 0;
    }
    const initialHp = Math.max(boss.weeklyFloor, safeProduct(population, boss.weeklyPerPlayer));
    await BossEvent.create([{ ...window, rulesApproved: true, initialHp, remainingHp: initialHp, population, settled: false }], { session });
    return { result: { id: window._id, initialHp, population } };
  });
}

const summaries = new Map();
async function bossStatus(period, at = new Date(), owner) {
  const id = bossPeriodId(period, at);
  const player = owner ? await BossPlayer.findById(`${id}:${owner}`).lean() : null;
  if (period === 'daily') return { _id: id, attempts: player?.attempts ?? 0, remaining: boss.attempts - (player?.attempts ?? 0), cleared: Boolean(player?.cleared) };
  let stored = summaries.get(id);
  if (!stored || Date.now() >= stored.expires) {
    const event = await BossEvent.findById(id).lean();
    if (!event) return null;
    const leaders = await BossPlayer.find({ event: id, contribution: { $gt: 0 } }).select('owner contribution')
      .sort({ contribution: -1, owner: 1 }).limit(10).lean();
    stored = { expires: Date.now() + 10000, event, leaders };
    if (summaries.size >= 4) summaries.delete(summaries.keys().next().value);
    summaries.set(id, stored);
  }
  return { ...stored.event, leaders: stored.leaders, attempts: player?.attempts ?? 0,
    remaining: boss.attempts - (player?.attempts ?? 0), contribution: player?.contribution ?? 0, qualified: Boolean(player?.qualified) };
}

async function fightBoss(action, period) {
  requireZoo(featureEnabled('BOSS'), 'disabled');
  requireZoo(period === 'daily' || period === 'weekly', 'invalid-event');
  return playerOperation({ ...action, kind: `boss-${period}` }, async (user, zoo, context) => {
    const { session, now, entropy, at } = context;
    const window = periodWindow(period, now());
    context.expectBefore(window.endsAt, 'boss-unavailable');
    const weekly = period === 'weekly';
    requireZoo(user.battleLevel >= (weekly ? boss.weeklyLevel : boss.dailyLevel), 'difficulty-locked');
    const event = weekly ? await BossEvent.findOne({ _id: window._id, settled: false, rulesApproved: true }).session(session) : null;
    requireZoo(!weekly || event, 'boss-unavailable');
    const id = `${window._id}:${user.userId}`;
    let row = await BossPlayer.findById(id).session(session);
    if (!row) {
      const entries = [...zoo.team];
      const ids = await teamIds(user, entries, session);
      const level = user.battleLevel;
      const snapshot = { ids, level, strategy: zoo.strategy, effective: ids.map(species => stats(byId[species], level)) };
      row = new BossPlayer({ _id: id, owner: user.userId, event: window._id, snapshot, boss: bossStats(snapshot, period),
        attempts: 0, contribution: 0, days: [], cleared: false, qualified: false, settled: false });
      const reservations = zoo.eventReservations ??= {};
      reservations[`boss-${period}`] = { entries, until: window.endsAt };
    }
    requireZoo(row.attempts < boss.attempts, 'boss-attempt-limit');
    const inputs = [row.snapshot, { boss: row.boss }];
    const fight = simulate(...inputs, { seed: entropy, trace: true });
    const won = fight.winner === 0;
    const reward = { coins: 0, battleExp: 0, crates: 0 };
    const priorBalance = user.balance;
    row.attempts++;
    const day = myanmarDay(now());
    if (!row.days.includes(day)) row.days.push(day);
    if (weekly) {
      const lost = row.boss.hp - fight.teams[1][0].hp;
      const points = Math.min(1000, Math.floor(1000 * lost / row.boss.hp));
      row.contribution = safeAdd(row.contribution, points);
      row.qualified = row.attempts >= 2 && row.days.length >= 2 && row.contribution >= boss.qualification;
      event.remainingHp = Math.max(0, event.remainingHp - points);
      await event.save({ session });
      Object.assign(reward, { points, contribution: row.contribution, qualified: row.qualified, remainingHp: event.remainingHp });
    } else if (won && !row.cleared) {
      row.cleared = true;
      const caps = daily(user, new Date(`${day}T00:00:00+06:30`));
      reward.coins = Math.max(0, Math.min(boss.dailyCoins, config.battle.coinCap - caps.coins));
      reward.battleExp = Math.max(0, Math.min(boss.dailyExp, config.battle.expCap - caps.exp));
      reward.crates = battleCrate(user, now(), 'dailyBoss', context.rng);
      caps.coins += reward.coins;
      caps.exp += reward.battleExp;
      user.balance = safeAdd(user.balance, reward.coins);
      if (reward.battleExp) reward.levelUpText = addBattleExpReward(user, reward.battleExp).levelUpText;
      if (eligible(user, zoo)) progress(zoo, now(), 'boss');
    }
    await row.save({ session });
    const outcome = await persist(action.id, `boss-${period}`, [user.userId], inputs, fight, { ...context, at });
    return { result: { ...reward, outcome, attempts: row.attempts }, mintedCoins: user.balance - priorBalance };
  });
}

async function settleWeekly(eventId, owner, { at = new Date(), clock = Date.now } = {}) {
  requireZoo(featureEnabled('BOSS'), 'disabled');
  return transact({ id: `${eventId}:reward:${owner}`, actor: owner, kind: 'world-boss-reward', at, clock }, async context => {
    const { session, now } = context;
    const event = await BossEvent.findOne({ _id: eventId, period: 'weekly', rulesApproved: true, endsAt: { $lte: now() } }).session(session);
    const row = await BossPlayer.findOne({ _id: `${eventId}:${owner}`, qualified: true, settled: false }).session(session);
    requireZoo(event && row, 'boss-unavailable');
    const user = await User.findOne({ userId: owner }).session(session);
    const zoo = stateOf(user);
    const defeated = event.remainingHp === 0;
    const coins = defeated ? boss.weeklyCoins : 0;
    const crates = defeated ? boss.weeklyCrates : 0;
    const shards = eligible(user, zoo) ? config.unique.weekBoss : 0;
    user.balance = safeAdd(user.balance, coins);
    user.boxes = safeAdd(user.boxes, crates);
    zoo.shards = safeAdd(zoo.shards, shards);
    row.settled = true;
    await savePlayer(user, session);
    await row.save({ session });
    return { result: { coins, crates, shards }, mintedCoins: coins };
  });
}

async function processBoss(at = new Date(), clock = Date.now) {
  if (!featureEnabled('BOSS')) return;
  const window = periodWindow('weekly', at);
  if (!await BossEvent.exists({ _id: window._id })) await createWeek(window, { at, clock });
  const past = await BossEvent.find({ period: 'weekly', rulesApproved: true, settled: false, endsAt: { $lte: at } })
    .sort({ endsAt: 1 }).limit(3).lean();
  for (const event of past) {
    const pending = await BossPlayer.find({ event: event._id, qualified: true, settled: false }).sort({ _id: 1 }).limit(20).lean();
    for (const row of pending) await settleWeekly(event._id, row.owner, { at, clock });
    if (pending.length === 0) await transact({ id: `${event._id}:finish`, actor: 'zoo:world-boss',
      kind: 'world-boss-finish', at, clock }, async ({ session }) => {
      await BossEvent.updateOne({ _id: event._id }, { $set: { settled: true } }, { session });
      return { result: { settled: true } };
    });
  }
}

module.exports = { bossPeriodId, periodWindow, bossStatus, fightBoss, createWeek, settleWeekly, processBoss };
