'use strict';

const { config } = require('../../data/zoo/config');
const { BossEvent, BossContribution, ZooTournament } = require('../../models/ZooEvents');
const { transact, loadPlayer, savePlayer, requireZoo } = require('./store');
const { teamIds, persist } = require('./battleService');
const { simulate } = require('./battle');
const { myanmarDay, myanmarWeek } = require('./unique');

function bossPeriodId(period, at) {
  requireZoo(period === 'daily' || period === 'weekly', 'invalid-event');
  return period === 'daily' ? `daily:${myanmarDay(at)}` : `weekly:${myanmarWeek(at)}`;
}

async function bossStatus(period, at = new Date()) {
  return BossEvent.findById(bossPeriodId(period, at)).lean();
}

// No reward logic is called by boss combat. Future qualification and rewards must use
// permanent claim keys against these contribution records.
async function fightBoss(action, period) {
  requireZoo(process.env.ZOO_V2_BOSS === '1', 'disabled');
  return transact({ ...action, kind: 'boss-fight' }, async context => {
    const { session, at, entropy } = context;
    const actor = await loadPlayer(action.actor, session);
    const event = await BossEvent.findOne({
      _id: bossPeriodId(period, at), rulesApproved: true, startsAt: { $lte: context.now() }, endsAt: { $gt: context.now() }, remainingHp: { $gt: 0 },
    }).session(session);
    requireZoo(event, 'boss-unavailable');
    context.expectBefore(event.endsAt, 'boss-unavailable');
    const input = [{ ids: await teamIds(actor, actor.zooV2.team, session), level: actor.battleLevel, strategy: actor.zooV2.strategy },
      { ids: event.team, level: event.level }];
    requireZoo(+at >= (actor.zooV2.nextPveAt ?? 0), 'battle-cooldown');
    const fight = simulate(...input, { seed: entropy, trace: true });
    const totalLost = fight.teams[1].reduce((sum, unit) => sum + unit.maxHp - unit.hp, 0);
    const damage = Math.min(totalLost, event.remainingHp);
    event.remainingHp -= damage;
    actor.zooV2.nextPveAt = +at + config.battle.pveCooldown;
    await event.save({ session });
    await savePlayer(actor, session);
    await BossContribution.create([{ _id: action.id, event: event.id, owner: actor.userId, damage, at }], { session });
    const outcome = await persist(action.id, `boss-${period}`, [actor.userId], input, fight, context);
    return { result: { outcome, damage, remainingHp: event.remainingHp } };
  });
}

function pair(registrations) {
  requireZoo(registrations.length >= 2 && (registrations.length & (registrations.length - 1)) === 0 &&
    new Set(registrations).size === registrations.length, 'invalid-bracket');
  const matches = [];
  for (let index = 0; index < registrations.length; index += 2) {
    matches.push({ players: registrations.slice(index, index + 2), results: [], winner: null });
  }
  return matches;
}

function advance(tournament, players, winner, recordId) {
  const round = tournament.rounds.at(-1);
  const match = round.find(entry => entry.players.every((id, index) => id === players[index]));
  requireZoo(match && !match.winner && !match.tieBreakPending, 'match-unavailable');
  requireZoo(winner === null || match.players.includes(winner), 'invalid-match-winner');
  match.results.push({ recordId, winner });
  const final = round.length === 1;
  const required = final ? 2 : 1;
  if (winner !== null && match.results.filter(game => game.winner === winner).length >= required) {
    match.winner = winner;
  } else if (match.results.length >= (final ? config.battle.tournament.finalBestOf : 1)) {
    // There is no approved tie-break policy. Keep the played record and stop
    // further games rather than running an unlimited series or minting rewards.
    match.tieBreakPending = true;
  }
  if (round.every(entry => entry.winner)) {
    if (round.length === 1) {
      tournament.champion = winner;
      tournament.status = 'finished';
    } else tournament.rounds.push(pair(round.map(entry => entry.winner)));
  }
}

async function tournamentJoin(action, id) {
  requireZoo(process.env.ZOO_V2_TOURNAMENT === '1', 'disabled');
  return transact({ ...action, kind: 'tournament-join' }, async ({ session, at, expectBefore, now }) => {
    const user = await loadPlayer(action.actor, session);
    const event = await ZooTournament.findOne({ _id: id, status: 'registration', startsAt: { $gt: now() } }).session(session);
    requireZoo(event && config.battle.tournament.sizes.includes(event.capacity) &&
      event.registrations.length < event.capacity && user.battleLevel >= config.battle.tournament.level, 'tournament-unavailable');
    expectBefore(event.startsAt, 'tournament-unavailable');
    requireZoo(!event.registrations.some(entry => entry.id === user.userId), 'tournament-already-entered');
    const entries = user.zooV2.team.slice();
    const ids = await teamIds(user, entries, session);
    event.registrations.push({ id: user.userId, entries, input: { ids, level: user.battleLevel, strategy: user.zooV2.strategy } });
    const reservations = user.zooV2.eventReservations ??= {};
    requireZoo(/^[\w-]{1,48}$/.test(id) && !['constructor', '__proto__', 'prototype'].includes(id), 'invalid-event');
    for (const [key, value] of Object.entries(reservations)) if (+value.until <= +at) delete reservations[key];
    requireZoo(Object.keys(reservations).length < 3, 'tournament-registration-limit');
    reservations[id] = { entries, until: event.endsAt };
    await savePlayer(user, session);
    if (event.registrations.length === event.capacity) {
      event.rounds = [pair(event.registrations.map(entry => entry.id))];
      event.status = 'ready';
    }
    await event.save({ session });
    return { result: { id, capacity: event.capacity, participants: event.registrations.length } };
  });
}

async function tournamentMatch(action, id) {
  requireZoo(process.env.ZOO_V2_TOURNAMENT === '1', 'disabled');
  return transact({ ...action, kind: 'tournament-match' }, async context => {
    const { session, at, entropy } = context;
    const event = await ZooTournament.findOne({ _id: id, status: 'ready',
      startsAt: { $lte: context.now() }, endsAt: { $gt: context.now() } }).session(session);
    const fixture = event?.rounds.at(-1)?.find(match => !match.winner && !match.tieBreakPending && match.players.includes(action.actor));
    requireZoo(fixture, 'match-unavailable');
    context.expectBefore(event.endsAt, 'match-unavailable');
    const entries = fixture.players.map(id => event.registrations.find(entry => entry.id === id));
    const inputs = entries.map(entry => entry.input);
    // A registered lineup is immutable; an invalid or surrendered lineup cannot enter combat.
    for (const entry of entries) {
      const user = await loadPlayer(entry.id, session);
      requireZoo(+at >= (user.zooV2.nextPvpAt ?? 0), 'battle-cooldown');
      await teamIds(user, entry.entries, session);
      user.zooV2.nextPvpAt = +at + config.battle.pvpCooldown;
      await savePlayer(user, session);
    }
    const fight = simulate(...inputs, { seed: entropy, trace: true });
    advance(event, fixture.players, fight.winner === null ? null : fixture.players[fight.winner], action.id);
    event.markModified('rounds');
    await event.save({ session });
    const outcome = await persist(action.id, 'tournament', fixture.players, inputs, fight, context);
    return { result: { outcome, champion: event.champion ?? null } };
  });
}

module.exports = { BossEvent, ZooTournament, bossPeriodId, bossStatus, fightBoss, pair, advance, tournamentJoin, tournamentMatch };
