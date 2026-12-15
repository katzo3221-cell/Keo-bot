'use strict';

const { config } = require('../../data/zoo/config');
const { byId, rankOrder } = require('../../data/zoo/catalog');
const { RankedProfile, RankedQueue } = require('../../models/ZooRanked');
const { addProfileExp } = require('../../models/User');
const { transact, readReceipt, loadPlayer, savePlayer, requireZoo } = require('./store');
const { safeAdd } = require('./rules');
const { simulate, teamPower } = require('./battle');
const { teamIds, persist, daily, matchesRanked, softReset, elo, battleCrate } = require('./battleService');

const { rules, featureEnabled, dayStart } = require('./finalRules');
const { myanmarDay } = require('./unique');

function approvedPolicy(environment = process.env) {
  if (!featureEnabled('RANKED', environment)) return null;
  let raw;
  try { raw = JSON.parse(environment.ZOO_V2_RANKED_POLICY ?? '{}'); }
  catch { requireZoo(false, 'ranked-policy-invalid-json'); }
  const value = raw?.seasonStart;
  const seasonStart = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? +dayStart(value) : Date.parse(value);
  requireZoo(Number.isFinite(seasonStart) && +dayStart(myanmarDay(seasonStart)) === seasonStart &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(value) || myanmarDay(seasonStart) === value), 'ranked-season-midnight-required');
  return { seasonStart };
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
    existing.history.push({ season: existing.season, rating: existing.rating, title: tier(existing.rating),
      wins: existing.wins, losses: existing.losses, draws: existing.draws });
    const missed = season - existing.season;
    existing.rating = missed === 1 ? softReset(existing.rating)
      : config.battle.initialRating + (existing.rating - config.battle.initialRating) * 0.5 ** missed;
    existing.season = season;
    existing.wins = 0;
    existing.losses = 0;
    existing.draws = 0;
  }
  return existing;
}

function teamRating(ids, level, strategy, elo) {
  return {
    ids, level, strategy, elo,
    cpr: teamPower(ids, level, true),
    individuals: ids.map(id => ({ id, rank: byId[id].kind === 'unique' ? rankOrder.indexOf('CL') : rankOrder.indexOf(byId[id].rank),
      power: teamPower([id], level, true) })).sort((a, b) => b.power - a.power || a.id.localeCompare(b.id, 'en')),
  };
}

function powerGap(left, right) {
  return Math.max(left, right) / Math.min(left, right) - 1;
}

function protectsRanks(left, right) {
  const { protection } = rules;
  if (left?.individuals?.length !== 3 || right?.individuals?.length !== 3) return false;
  const highest = team => Math.max(...team.individuals.map(animal => animal.rank));
  return Math.abs(highest(left) - highest(right)) <= protection.highestRank &&
    powerGap(left.cpr, right.cpr) <= protection.team + Number.EPSILON &&
    powerGap(left.individuals[0].power, right.individuals[0].power) <= protection.strongest + Number.EPSILON &&
    left.individuals.every((animal, index) => {
      const rival = right.individuals[index];
      return Math.abs(animal.rank - rival.rank) <= protection.pairedRank &&
        powerGap(animal.power, rival.power) <= protection.individual + Number.EPSILON;
    });
}

async function lockedTeam(user, ticket, profile, session) {
  const snapshot = ticket.team;
  const reservation = user.zooV2.eventReservations?.ranked;
  requireZoo(snapshot && reservation && +reservation.until === +ticket.expiresAt &&
    JSON.stringify(reservation.entries) === JSON.stringify(snapshot.entries), 'invalid-team');
  const ids = await teamIds(user, snapshot.entries, session);
  requireZoo(JSON.stringify(ids) === JSON.stringify(snapshot.ids), 'invalid-team');
  return teamRating(ids, snapshot.level, snapshot.strategy, profile.rating);
}

async function participate(action, step, policy, rivalId) {
  return transact({ ...action, kind: `ranked-${step}` }, async context => {
    const { session, now, entropy } = context;
    const at = now();
    const season = seasonAt(policy, at);
    context.expectBefore(new Date(policy.seasonStart + season * config.battle.rankedSeasonMs), 'ranked-season-pending');
    const actor = await loadPlayer(action.actor, session);
    const stats = await ladder(actor.userId, season, session);
    if (step === 'cancel') {
      await RankedQueue.deleteOne({ _id: actor.userId }, { session });
      if (actor.zooV2.eventReservations?.ranked) {
        delete actor.zooV2.eventReservations.ranked;
        await savePlayer(actor, session);
      }
      return { result: { status: 'cancelled' } };
    }
    if (step === 'join') {
      const current = await RankedQueue.findOne({ _id: actor.userId, season, expiresAt: { $gt: at } }).session(session);
      if (current) return { result: { status: 'searching', expiresAt: current.expiresAt } };
      requireZoo(+at >= (actor.zooV2.nextPvpAt ?? 0), 'battle-cooldown');
      const entries = [...actor.zooV2.team];
      const ids = await teamIds(actor, entries, session);
      const team = teamRating(ids, actor.battleLevel, actor.zooV2.strategy, stats.rating);
      const expiresAt = new Date(+at + 90000);
      (actor.zooV2.eventReservations ??= {}).ranked = { entries, until: expiresAt };
      await savePlayer(actor, session);
      await RankedQueue.updateOne({ _id: actor.userId },
        { $set: { joinedAt: at, expiresAt, season, elo: team.elo, cpr: team.cpr, team: { entries, ids, level: team.level, strategy: team.strategy } } },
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
    const team = await lockedTeam(actor, ticket, stats, session);
    const otherTeam = await lockedTeam(rival, rivalTicket, opponent, session);
    const wait = +now() - Math.max(+ticket.joinedAt, +rivalTicket.joinedAt);
    requireZoo(matchesRanked(team, otherTeam, wait, protectsRanks), 'ranked-match-unavailable');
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
    const crates = [0, 0];
    for (const [index, user] of users.entries()) {
      const result = combat.winner === null ? 0.5 : combat.winner === index ? 1 : 0;
      const rating = ratings[index];
      rating.rating = elo(before[index], before[1 - index], result);
      rating[result === 1 ? 'wins' : result === 0 ? 'losses' : 'draws']++;
      const oldBalance = user.balance;
      if (result === 1) crates[index] = battleCrate(user, at, 'ranked', context.rng);
      delete user.zooV2.eventReservations.ranked;
      if (result !== 0.5) addProfileExp(user, result === 1 ? 20 : 5, at);
      mintedCoins = safeAdd(mintedCoins, user.balance - oldBalance);
      await savePlayer(user, session);
      await rating.save({ session });
    }
    await RankedQueue.deleteMany({ _id: { $in: users.map(user => user.userId) } }, { session });
    const outcome = await persist(action.id, 'ranked', users.map(user => user.userId), inputs, combat, context);
    return { result: { id: action.id, status: 'matched', outcome, crates, rating: ratings.map(entry => entry.rating) }, mintedCoins };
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
  // Expired tickets cannot settle even if the cleanup worker is delayed.
  const expired = await RankedQueue.find({ expiresAt: { $lte: at } }).limit(20).select('_id expiresAt').lean();
  for (const ticket of expired) {
    await transact({ id: `zoo-ranked-expire:${ticket._id}:${+ticket.expiresAt}`, actor: ticket._id,
      kind: 'ranked-expire', at, clock }, async ({ session }) => {
      await RankedQueue.deleteOne({ _id: ticket._id, expiresAt: ticket.expiresAt }, { session });
      return { result: { status: 'expired' } };
    });
  }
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
  return { searching: +ticket?.expiresAt > Date.now(), expiresAt: ticket?.expiresAt, rating: profile?.rating, history: profile?.history ?? [] };
}

const tier = rating => config.battle.tiers.findLast(([, minimum]) => rating >= minimum)?.[0] ?? 'Bronze';

module.exports = { approvedPolicy, participate, search, protectsRanks, processQueue, queueStatus, tier, teamRating, powerGap };
