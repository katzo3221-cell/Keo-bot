'use strict';

const { config } = require('../../data/zoo/config');
const { byId, rankOrder } = require('../../data/zoo/catalog');
const { RankedProfile, RankedQueue } = require('../../models/ZooRanked');
const { addProfileExp } = require('../../models/User');
const { transact, readReceipt, loadPlayer, savePlayer, requireZoo } = require('./store');
const { safeAdd } = require('./rules');
const { simulate, teamPower } = require('./battle');
const { teamIds, persist, daily, matchesRanked, softReset, elo } = require('./battleService');

function approvedPolicy(environment = process.env) {
  if (environment.ZOO_V2_RANKED !== '1') return null;
  const raw = JSON.parse(environment.ZOO_V2_RANKED_POLICY ?? '{}');
  const seasonStart = Date.parse(raw.seasonStart);
  const { maxRankGap, maxIndividualGap } = raw;
  requireZoo(Number.isFinite(seasonStart) && Number.isSafeInteger(maxRankGap) && maxRankGap >= 0 &&
    maxRankGap < rankOrder.length && Number.isFinite(maxIndividualGap) &&
    maxIndividualGap >= 0 && maxIndividualGap < 1, 'ranked-policy-required');
  return { seasonStart, maxRankGap, maxIndividualGap };
}

function seasonAt(policy, at) {
  requireZoo(+at >= policy.seasonStart, 'ranked-season-pending');
  return Math.floor((+at - policy.seasonStart) / config.battle.rankedSeasonMs) + 1;
}

async function ladder(userId, season, session) {
  const existing = await RankedProfile.findById(userId).session(session);
  if (!existing) return new RankedProfile({ _id: userId, season, rating: 1000, wins: 0, losses: 0, draws: 0 });
  requireZoo(existing.season <= season, 'ranked-season-pending');
  if (existing.season !== season) {
    for (let missed = existing.season; missed < season; missed++) existing.rating = softReset(existing.rating);
    existing.season = season;
    existing.wins = 0;
    existing.losses = 0;
    existing.draws = 0;
  }
  return existing;
}

function teamRating(ids, user, profile) {
  return {
    ids, level: user.battleLevel, strategy: user.zooV2.strategy, elo: profile.rating,
    cpr: teamPower(ids, user.battleLevel, true),
    individuals: ids.map(id => ({ rank: byId[id].kind === 'unique' ? 10 : rankOrder.indexOf(byId[id].rank),
      power: teamPower([id], user.battleLevel, true) })).sort((a, b) => b.power - a.power),
  };
}

function protectsRanks(left, right, policy) {
  return left.individuals.every((animal, index) => {
    const rival = right.individuals[index];
    return Math.abs(animal.rank - rival.rank) <= policy.maxRankGap &&
      Math.abs(animal.power - rival.power) <= Math.min(animal.power, rival.power) * policy.maxIndividualGap;
  });
}

async function participate(action, step, policy, rivalId) {
  return transact({ ...action, kind: `ranked-${step}` }, async context => {
    const { session, now, entropy } = context;
    const at = now();
    const season = seasonAt(policy, at);
    const actor = await loadPlayer(action.actor, session);
    const stats = await ladder(actor.userId, season, session);
    if (step === 'cancel') {
      await RankedQueue.deleteOne({ _id: actor.userId }, { session });
      return { result: { status: 'cancelled' } };
    }
    const team = teamRating(await teamIds(actor, actor.zooV2.team, session), actor, stats);
    if (step === 'join') {
      const current = await RankedQueue.findOne({ _id: actor.userId, season, expiresAt: { $gt: at } }).session(session);
      if (current) return { result: { status: 'searching', expiresAt: current.expiresAt } };
      requireZoo(+at >= (actor.zooV2.nextPvpAt ?? 0), 'battle-cooldown');
      const expiresAt = new Date(+at + 90000);
      await RankedQueue.updateOne({ _id: actor.userId },
        { $set: { joinedAt: at, expiresAt, season, elo: team.elo, cpr: team.cpr } },
        { upsert: true, session });
      await stats.save({ session });
      return { result: { status: 'searching', expiresAt } };
    }
    requireZoo(rivalId && rivalId !== actor.userId, 'invalid-counterparty');
    const ticket = await RankedQueue.findOne({ _id: actor.userId, season, expiresAt: { $gt: at } }).session(session);
    const rivalTicket = await RankedQueue.findOne({ _id: rivalId, season, expiresAt: { $gt: at } }).session(session);
    requireZoo(ticket && rivalTicket, 'ranked-queue-expired');
    context.expectBefore(ticket.expiresAt, 'ranked-queue-expired');
    context.expectBefore(rivalTicket.expiresAt, 'ranked-queue-expired');
    const rival = await loadPlayer(rivalId, session);
    const opponent = await ladder(rivalId, season, session);
    const otherTeam = teamRating(await teamIds(rival, rival.zooV2.team, session), rival, opponent);
    const wait = +now() - Math.max(+ticket.joinedAt, +rivalTicket.joinedAt);
    requireZoo(matchesRanked(team, otherTeam, wait, (left, right) => protectsRanks(left, right, policy)), 'ranked-match-unavailable');
    const users = [actor, rival];
    const inputs = [team, otherTeam];
    const ratings = [stats, opponent];
    const days = users.map(user => daily(user, at));
    for (const [index, user] of users.entries()) {
      const otherId = users[1 - index].userId;
      const day = days[index];
      day.rankedOpponents ??= {};
      requireZoo(+at >= (user.zooV2.nextPvpAt ?? 0), 'battle-cooldown');
      requireZoo((day.rankedOpponents[otherId] ?? 0) < config.battle.sameOpponentCap, 'ranked-opponent-limit');
      day.rankedOpponents[otherId] = (day.rankedOpponents[otherId] ?? 0) + 1;
      user.zooV2.nextPvpAt = +at + config.battle.pvpCooldown;
    }
    const combat = simulate(...inputs, { seed: entropy, ranked: true, trace: true });
    const before = [stats.rating, opponent.rating];
    let mintedCoins = 0;
    for (const [index, user] of users.entries()) {
      const result = combat.winner === null ? 0.5 : combat.winner === index ? 1 : 0;
      const rating = ratings[index];
      rating.rating = elo(before[index], before[1 - index], result);
      rating[result === 1 ? 'wins' : result === 0 ? 'losses' : 'draws']++;
      const oldBalance = user.balance;
      if (result !== 0.5) addProfileExp(user, result === 1 ? 20 : 5, at);
      mintedCoins = safeAdd(mintedCoins, user.balance - oldBalance);
      await savePlayer(user, session);
      await rating.save({ session });
    }
    await RankedQueue.deleteMany({ _id: { $in: users.map(user => user.userId) } }, { session });
    const outcome = await persist(action.id, 'ranked', users.map(user => user.userId), inputs, combat, context);
    return { result: { id: action.id, status: 'matched', outcome, rating: ratings.map(entry => entry.rating) }, mintedCoins };
  });
}

async function search(action, policy) {
  const receipt = await readReceipt(action.id, action.actor, 'ranked-match');
  if (receipt) return receipt;
  const at = new Date(Math.max(+(action.at ?? 0), (action.clock ?? Date.now)()));
  const season = seasonAt(policy, at);
  const ticket = await RankedQueue.findOne({ _id: action.actor, season, expiresAt: { $gt: at } }).lean();
  requireZoo(ticket, 'ranked-queue-expired');
  const potentials = await RankedQueue.find({ _id: { $ne: action.actor }, season, expiresAt: { $gt: at },
    elo: { $gte: ticket.elo - 250, $lte: ticket.elo + 250 } }).sort({ joinedAt: 1 }).limit(25).lean();
  for (const other of potentials) {
    try {
      return await participate({ ...action, at }, 'match', policy, other._id);
    } catch (error) {
      if (!['ranked-queue-expired','ranked-match-unavailable','battle-cooldown','ranked-opponent-limit',
        'account-unavailable','invalid-team'].includes(error.code)) throw error;
    }
  }
  return { status: 'searching', expiresAt: ticket.expiresAt };
}

async function processQueue(policy, at = new Date(), clock = Date.now) {
  const season = seasonAt(policy, at);
  const candidates = await RankedQueue.find({ season, expiresAt: { $gt: at } })
    .sort({ joinedAt: 1, _id: 1 }).limit(25).lean();
  let matched = 0;
  for (const candidate of candidates) {
    try {
      const result = await search({
        actor: candidate._id, id: `zoo-ranked-queue:${candidate._id}:${+candidate.joinedAt}`, at, clock,
      }, policy);
      if (result.status === 'matched') matched++;
    } catch (error) {
      if (error.code === 'zoo-writes-paused') break;
      if (!['ranked-queue-expired', 'account-unavailable', 'invalid-team'].includes(error.code)) throw error;
    }
  }
  return matched;
}

async function queueStatus(userId) {
  const ticket = await RankedQueue.findById(userId).lean();
  const profile = await RankedProfile.findById(userId).lean();
  return { searching: +ticket?.expiresAt > Date.now(), expiresAt: ticket?.expiresAt, rating: profile?.rating };
}

const tier = rating => config.battle.tiers.findLast(([, minimum]) => rating >= minimum)?.[0] ?? 'Bronze';

module.exports = { approvedPolicy, participate, search, protectsRanks, processQueue, queueStatus, tier };
