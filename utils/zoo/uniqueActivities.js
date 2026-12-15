'use strict';

const { createHmac } = require('node:crypto');
const { User } = require('../../models/User');
const { UniqueSeason, UniqueInstance, UniqueEvent, UniqueEventPlayer } = require('../../models/ZooUnique');
const { config } = require('../../data/zoo/config');
const { rules, dayMs, finalEnabled } = require('./finalRules');
const { myanmarDay, eligible, mint } = require('./unique');
const { playerOperation, transact, savePlayer, stateOf, requireZoo } = require('./store');
const { discoveredActive, safeAdd } = require('./rules');

function eventWindow(season, ordinal) {
  const start = +season.startsAt + rules.event.offsets[ordinal] * dayMs;
  return { _id: `unique-event:${season._id}:${ordinal}`, season: season._id, ordinal, startsAt: new Date(start),
    endsAt: new Date(start + rules.event.duration * dayMs) };
}

async function eventActivity(user, context, kind) {
  if (!finalEnabled()) return;
  const { session, at } = context;
  const season = await UniqueSeason.findOne({ _id: config.unique.season, startsAt: { $lte: at }, endsAt: { $gt: at } }).session(session).lean();
  if (!season) return;
  const ordinal = rules.event.offsets.findIndex((offset) =>
    +at >= +season.startsAt + offset * dayMs && +at < +season.startsAt + (offset + rules.event.duration) * dayMs);
  if (ordinal < 0) return;
  const event = eventWindow(season, ordinal);
  context.expectBefore(event.endsAt, 'event-window-ended');
  const id = `${event._id}:${user.userId}`;
  const row = await UniqueEventPlayer.findById(id).session(session) ?? new UniqueEventPlayer({
    _id: id, event: event._id, owner: user.userId, points: 0, days: {}, activeDays: 0,
  });
  const day = myanmarDay(at);
  const counts = row.days[day] ??= { hunts: 0, pve: 0 };
  const wasActive = counts.hunts >= 10 || counts.pve > 0;
  counts[kind] = safeAdd(counts[kind], 1);
  row.points = safeAdd(row.points, kind === 'pve' ? 10 : 1);
  if (!wasActive && (counts.hunts >= 10 || counts.pve > 0)) row.activeDays++;
  row.markModified('days');
  await row.save({ session });
}

async function achievements(user, context) {
  if (!finalEnabled() || !eligible(user, user.zooV2)) return null;
  const zoo = user.zooV2;
  const ruleset = rules.achievements;
  const species = Object.entries({
    chronosturtle: discoveredActive(zoo).length >= ruleset.chronosturtle,
    aurorastag: zoo.totalHunts >= ruleset.aurorastag,
    tempesteagle: user.battleLevel >= 15 && zoo.qualifyingPveWins >= ruleset.tempesteagle,
  }).filter(([, passes]) => passes);
  if (!species.length) return null;
  const season = await UniqueSeason.findOne({ _id: config.unique.season, startsAt: { $lte: context.now() },
    endsAt: { $gt: context.now() } }).session(context.session).lean();
  if (!season) return null;
  for (const [speciesId] of species) {
    if (season.counts?.[speciesId]?.achievement) continue;
    const award = await mint(user, zoo, context, 'achievement', context.operation, {
      speciesId,
    });
    if (award) return award;
  }
  return null;
}

async function settleEvent(season, ordinal, { at = new Date(), clock = Date.now, entropy } = {}) {
  requireZoo(finalEnabled(), 'disabled');
  const window = eventWindow(season, ordinal);
  return transact({ id: `${window._id}:settle`, actor: 'zoo:unique-events', kind: 'unique-event-settle', at, clock, entropy }, async context => {
    const { session } = context;
    requireZoo(+context.now() >= +window.endsAt, 'event-window-active');
    const previous = await UniqueEvent.find({ season: season._id, ordinal: { $lt: ordinal }, status: 'settled' }).session(session).lean();
    requireZoo(previous.length === ordinal, 'event-previous-unsettled');
    const available = rules.event.slots * (ordinal + 1) - previous.reduce((sum, entry) => sum + entry.winners.length, 0);
    const awarded = [];
    // Keep a bounded set of the lowest HMAC values. The seed gives each eligible account one uniformly ranked entry.
    const candidates = UniqueEventPlayer.find({ event: window._id, points: { $gte: rules.event.points },
      activeDays: { $gte: rules.event.days } }).select('owner').session(session).lean().cursor();
    for await (const { owner } of candidates) {
      const priority = createHmac('sha256', context.entropy).update(owner).digest('hex');
      if (awarded.length === available && priority >= awarded.at(-1).priority) continue;
      const user = await User.findOne({ userId: owner, 'zooV2.version': 2 }).session(session);
      if (!user || !eligible(user, user.zooV2) || await UniqueInstance.exists({
        season: season._id, originalOwner: owner, method: 'event',
      }).session(session)) continue;
      awarded.push({ user, priority });
      awarded.sort((a, b) => a.priority.localeCompare(b.priority, 'en'));
      if (awarded.length > available) awarded.pop();
    }
    const winners = [];
    for (const { user, priority } of awarded) {
      const instance = await mint(user, stateOf(user), context, 'event', context.operation,
        { seasonId: season._id, earnedAt: new Date(+window.endsAt - 1) });
      if (!instance) break;
      await savePlayer(user, session);
      winners.push({ owner: user.userId, priority, ...instance });
    }
    await UniqueEvent.create([{ ...window, status: 'settled', seed: context.entropy, winners, available }], { session });
    return { result: { id: window._id, winners, unfilled: available - winners.length } };
  });
}

async function processUnique(at = new Date(), clock = Date.now) {
  if (!finalEnabled()) return;
  const season = await UniqueSeason.findById(config.unique.season).lean();
  if (!season || +at < +season.startsAt) return;
  for (const ordinal of rules.event.offsets.keys()) {
    const window = eventWindow(season, ordinal);
    if (+at < +window.endsAt) break;
    if (!await UniqueEvent.exists({ _id: window._id, status: 'settled' })) await settleEvent(season, ordinal, { at, clock });
  }
  if (+at >= +season.endsAt) return;
  // Recheck migrated collections in deterministic database order. A receipt is
  // written only for accounts in this initial backlog. Ordinary writes check inline.
  const collectionAward = await UniqueInstance.exists({ speciesId: 'chronosturtle', method: 'achievement' });
  if (collectionAward) return;
  const owners = await UniqueInstance.find({ season: season._id, method: 'achievement' }).distinct('originalOwner');
  const candidates = await User.find({ 'zooV2.version': 2, collectedCount: { $gte: rules.achievements.chronosturtle },
    level: { $gte: 15 }, isBanned: { $ne: true }, rulesAcceptedVersion: { $gte: 1 }, userId: { $nin: owners } })
    .sort({ _id: 1 }).limit(12).select('userId').lean();
  for (const user of candidates) {
    const result = await playerOperation({ actor: user.userId, id: `zoo-achievement-backfill:${season._id}:${user.userId}`,
      at, clock, kind: 'zoo-achievement-backfill' }, async (player, _zoo, context) => {
      const award = await achievements(player, context);
      return { result: { award } };
    }).catch(error => {
      if (error.code === 'account-unavailable') return { award: null };
      throw error;
    });
    if (result.award?.speciesId === 'chronosturtle') break;
  }
}

async function eventStatus(owner, at = new Date()) {
  const season = await UniqueSeason.findById(config.unique.season).lean();
  if (!season) return null;
  const windows = rules.event.offsets.map((_, ordinal) => eventWindow(season, ordinal));
  const window = windows.find(entry => +entry.endsAt > +at) ?? windows.at(-1);
  const [entry, result] = await Promise.all([
    UniqueEventPlayer.findById(`${window._id}:${owner}`).lean(),
    UniqueEvent.findById(window._id).lean(),
  ]);
  return { ...window, points: entry?.points ?? 0, days: entry?.activeDays ?? 0, seed: result?.seed, winners: result?.winners };
}

module.exports = { eventActivity, achievements, settleEvent, eventWindow, processUnique, eventStatus };
