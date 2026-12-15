'use strict';

const { createHmac } = require('node:crypto');
const { User } = require('../../models/User');
const { ZooTournament: Tournament, TournamentEntry } = require('../../models/ZooEvents');
const { rules, featureEnabled, dayMs, dayStart } = require('./finalRules');
const { config } = require('../../data/zoo/config');
const { myanmarWeek, eligible, mint } = require('./unique');
const { simulate } = require('./battle');
const { teamIds, BattleRecord } = require('./battleService');
const { teamRating, protectsRanks } = require('./ranked');
const { generator } = require('./random');
const { stateOf, loadPlayer, savePlayer, transact, requireZoo } = require('./store');
const { fenceWrite, sessionTransaction } = require('./cutover');
const { safeAdd } = require('./rules');

function schedule(at) {
  const monday = myanmarWeek(at);
  const start = +dayStart(monday);
  const saturday = start + 5 * dayMs;
  return { _id: `weekly-tournament:${monday}`, opensAt: new Date(start + 4 * dayMs + 19 * 3600000),
    closesAt: new Date(saturday + (18 * 60 + 45) * 60000), startsAt: new Date(saturday + 19 * 3600000),
    endsAt: new Date(start + 11 * dayMs + 19 * 3600000) };
}

async function ensure(window, at, clock) {
  return transact({ id: `${window._id}:open`, actor: 'zoo:tournament', kind: 'tournament-open', at, clock }, async context => {
    requireZoo(+context.now() >= +window.opensAt, 'tournament-unavailable');
    await Tournament.create([{ ...window, status: 'registration', seed: context.entropy, sequence: 0 }], { session: context.session });
    return { result: { id: window._id } };
  });
}

async function tournamentJoin(action, eventId) {
  requireZoo(featureEnabled('TOURNAMENT'), 'disabled');
  return transact({ ...action, kind: 'tournament-join' }, async context => {
    const { session, now, expectBefore } = context;
    const window = schedule(now());
    requireZoo(!eventId || eventId === window._id, 'tournament-unavailable');
    const event = await Tournament.findOne({ _id: window._id, status: 'registration', opensAt: { $lte: now() } }).session(session);
    requireZoo(event, 'tournament-unavailable');
    expectBefore(event.closesAt, 'tournament-unavailable');
    const user = await loadPlayer(action.actor, session);
    requireZoo(user.battleLevel >= config.battle.tournament.level, 'difficulty-locked');
    const entries = [...user.zooV2.team];
    const ids = await teamIds(user, entries, session);
    const team = teamRating(ids, user.battleLevel, user.zooV2.strategy, 0);
    const id = `${event.id}:${user.userId}`;
    const existing = await TournamentEntry.findById(id).session(session);
    const order = existing?.order ?? ++event.sequence;
    await TournamentEntry.updateOne({ _id: id }, { $set: { owner: user.userId, event: event.id, order, entries, team } }, { session, upsert: true });
    (user.zooV2.eventReservations ??= {})[event.id] = { entries, until: event.endsAt };
    await savePlayer(user, session);
    await event.save({ session });
    return { result: { id: event.id, position: order, closesAt: event.closesAt } };
  });
}

function* bracketSearch(total, previous, budget) {
  const sizes = [...config.battle.tournament.sizes].reverse();
  // Earlier builds stored array offsets. Restart that search against the same
  // locked registrations rather than pairing offsets as snapshots.
  const checkpoint = previous?.path?.some(entry => typeof entry === 'number') ? null : previous;
  const { sizeIndex = 0, path = [], cursors = [0] } = checkpoint ?? {};
  let index = sizeIndex;
  let visits = 0;
  while (index < sizes.length && visits < budget) {
    const size = sizes[index];
    if (path.length === size) return { selected: path };
    const position = path.length;
    const next = cursors[position]++;
    visits++;
    if (total - next < size - position) {
      if (path.length) { path.pop(); cursors.pop(); }
      else { index++; cursors[0] = 0; }
      continue;
    }
    const entry = yield next;
    if (!entry) {
      cursors[position]--;
      return { search: { sizeIndex: index, path, cursors } };
    }
    if (path.every(prior => protectsRanks(prior.team, entry.team))) {
      path.push(entry);
      cursors.push(next + 1);
    }
  }
  return index === sizes.length ? { selected: [] } : { search: { sizeIndex: index, path, cursors } };
}

function selectBracket(entries, previous, budget = 2500) {
  const search = bracketSearch(entries.length, previous, budget);
  let result = search.next();
  while (!result.done) result = search.next(entries[result.value]);
  return result.value;
}

async function selectRegisteredBracket(event, session) {
  const filter = { event: event.id, eligibleAtClose: true };
  const total = await TournamentEntry.countDocuments(filter).session(session);
  const search = bracketSearch(total, event.search, 2500);
  // Keep at most three pages in memory and yield if traversal would need more
  // I/O. The snapshot and next cursor persist in the tournament document.
  const pages = new Map();
  let reads = 0;
  let result = search.next();
  while (!result.done) {
    const index = result.value;
    const page = Math.floor(index / 64);
    if (!pages.has(page)) {
      if (reads === 12) return search.next().value;
      if (pages.size === 3) pages.delete(pages.keys().next().value);
      const entries = await TournamentEntry.find(filter).sort({ order: 1 }).skip(page * 64).limit(64)
        .select('owner team -_id').session(session).lean();
      pages.set(page, entries);
      reads++;
    }
    result = search.next(pages.get(page)[index % 64]);
  }
  return result.value;
}

function pair(players) {
  return Array.from({ length: players.length / 2 }, (_, index) =>
    ({ players: players.slice(index * 2, index * 2 + 2), games: [], winner: null }));
}

function resolveGame(teams, root, seriesGame) {
  const attempts = [];
  let winner;
  let decidedBy = 'combat';
  for (let attempt = 0; attempt < 2; attempt++) {
    const seed = createHmac('sha256', root).update(`${seriesGame}:${attempt}`).digest('hex');
    const fight = simulate(...teams, { seed, ranked: true, trace: false, damageTotals: true });
    attempts.push({ seed, fight });
    if (fight.winner !== null) {
      winner = fight.winner;
      break;
    }
  }
  if (winner === undefined) {
    const { ratios, damageBySide, teams: rosters } = attempts.at(-1).fight;
    const initial = rosters.map(team => team.reduce((sum, unit) => sum + unit.maxHp, 0));
    const hp = ratios[0] - ratios[1];
    const damage = damageBySide[0] * initial[0] - damageBySide[1] * initial[1];
    if (hp) { winner = hp > 0 ? 0 : 1; decidedBy = 'hp'; }
    else if (damage) { winner = damage > 0 ? 0 : 1; decidedBy = 'damage'; }
    else { winner = generator(`${attempts.at(-1).seed}:tie-break`)() < 0.5 ? 0 : 1; decidedBy = 'seed'; }
  }
  return { winner, attempts, decidedBy };
}

async function award(event, rounds, context) {
  const final = rounds.at(-1)[0];
  const semi = rounds.at(-2);
  const owners = [final.winner, final.players.find(id => id !== final.winner),
    ...semi.map(match => match.players.find(id => id !== match.winner))];
  requireZoo(owners.every(Boolean) && new Set(owners).size === 4, 'invalid-tournament-prizes');
  let mintedCoins = 0;
  for (const [index, owner] of owners.entries()) {
    const [coins, crates, title] = rules.tournament.prizes[index];
    const user = await User.findOne({ userId: owner }).session(context.session);
    const zoo = stateOf(user);
    let unique = null;
    if (index === 0 && eligible(user, zoo)) unique = await mint(user, zoo, context, 'tournament', context.operation,
      { earnedAt: event.startsAt });
    if (title) {
      zoo.titles ??= [];
      if (!zoo.titles.includes(title)) zoo.titles.push(title);
    }
    user.balance = safeAdd(user.balance, coins);
    user.boxes = safeAdd(user.boxes, crates);
    await savePlayer(user, context.session);
    mintedCoins = safeAdd(mintedCoins, coins);
    event.rewards.push({ owner, coins, crates, ...(title ? { title } : {}), ...(unique ? { unique } : {}) });
  }
  return mintedCoins;
}

async function lockRegistrations(event, session) {
  const batch = await TournamentEntry.find({ event: event.id, eligibleAtClose: { $exists: false } })
    .sort({ order: 1 }).limit(32).session(session);
  for (const entry of batch) {
    try {
      const user = await loadPlayer(entry.owner, session);
      const reservation = user.zooV2.eventReservations?.[event.id];
      requireZoo(reservation && +reservation.until === +event.endsAt &&
        JSON.stringify(reservation.entries) === JSON.stringify(entry.entries), 'invalid-team');
      const ids = await teamIds(user, entry.entries, session);
      requireZoo(JSON.stringify(ids) === JSON.stringify(entry.team.ids) &&
        user.battleLevel >= config.battle.tournament.level, 'invalid-team');
      entry.eligibleAtClose = true;
    } catch (error) {
      if (!['account-unavailable', 'migration-required', 'invalid-team'].includes(error.code)) throw error;
      entry.eligibleAtClose = false;
    }
    await entry.save({ session });
  }
  return batch.length < 32;
}

async function stepTournament(eventId, { at = new Date(), clock = Date.now } = {}) {
  requireZoo(featureEnabled('TOURNAMENT'), 'disabled');
  const current = await Tournament.findById(eventId).lean();
  if (!current || !['registration', 'ready'].includes(current.status) ||
    +at < +(current.status === 'registration' ? current.closesAt : current.startsAt)) return null;
  const sequence = current.sequence;
  return transact({ id: `${eventId}:step:${sequence}`, actor: 'zoo:tournament',
    kind: 'tournament-step', at, clock }, async context => {
    const { session, now } = context;
    const event = await Tournament.findOne({ _id: eventId, sequence }).session(session);
    requireZoo(event, 'tournament-step-stale');
    let mintedCoins = 0;
    if (event.status === 'registration') {
      requireZoo(+now() >= +event.closesAt, 'tournament-unavailable');
      if (!event.search && !await lockRegistrations(event, session)) {
        event.sequence++;
        await event.save({ session });
        return { result: { status: event.status, champion: null } };
      }
      const result = await selectRegisteredBracket(event, session);
      if (result.search) { event.search = result.search; event.markModified('search'); }
      else if (!result.selected.length) event.status = 'cancelled';
      else {
        event.status = 'ready';
        event.capacity = result.selected.length;
        event.registrations = result.selected.map(({ owner, team }) => ({ owner, team }));
        event.rounds = [pair(result.selected.map(entry => entry.owner))];
        event.search = undefined;
      }
    } else {
      requireZoo(+now() >= +event.startsAt, 'tournament-unavailable');
      // Persist the entire bracket. An atomic array push can otherwise save the
      // next round while losing the update to the last fixture in this round.
      const rounds = event.toObject().rounds;
      const round = rounds.at(-1);
      const match = round.find(fixture => fixture.winner === null);
      const final = round.length === 1;
      const names = match.players;
      const teams = names.map(id => event.registrations.find(entry => entry.owner === id).team);
      const key = `${rounds.length}:${round.indexOf(match)}:${match.games.length}`;
      const result = resolveGame(teams, event.seed, key);
      const records = [];
      for (const [index, attempt] of result.attempts.entries()) {
        const record = `${eventId}:game:${key}:${index}`;
        const { fight, seed } = attempt;
        const outcome = fight;
        await BattleRecord.create([{ _id: record, players: names, mode: 'tournament', at: context.at,
          inputs: teams, outcome, version: outcome.version, seed }], { session });
        records.push(record);
      }
      const winner = names[result.winner];
      match.games.push({ winner, records, decidedBy: result.decidedBy });
      if (!final || match.games.filter(game => game.winner === winner).length === 2) match.winner = winner;
      if (round.every(fixture => fixture.winner !== null)) {
        if (!final) rounds.push(pair(round.map(fixture => fixture.winner)));
        else {
          event.champion = winner;
          event.finalRecord = records.at(-1);
          event.status = 'finished';
          mintedCoins = await award(event, rounds, context);
        }
      }
      event.rounds = rounds;
      event.markModified('rounds');
    }
    event.sequence++;
    await event.save({ session });
    return { result: { status: event.status, champion: event.champion ?? null }, mintedCoins };
  });
}

async function releaseReservations(event, at, clock) {
  const selected = event.status === 'ready' ? event.registrations.map(entry => entry.owner) : [];
  const pending = await TournamentEntry.find({ event: event._id, released: { $ne: true }, owner: { $nin: selected } })
    .sort({ order: 1 }).limit(24).lean();
  for (const entry of pending) {
    await transact({ id: `${entry.id ?? entry._id}:release`, actor: entry.owner, kind: 'tournament-unlock', at, clock }, async ({ session }) => {
      const user = await User.findOne({ userId: entry.owner, 'zooV2.version': 2 }).session(session);
      if (user?.zooV2.eventReservations?.[event._id]) {
        delete user.zooV2.eventReservations[event._id];
        await savePlayer(user, session);
      }
      await TournamentEntry.updateOne({ _id: entry._id }, { $set: { released: true } }, { session });
      return { result: { released: true } };
    });
  }
  if (pending.length < 24 && event.status !== 'ready') {
    await transact({ id: `${event._id}:release-finished`, actor: 'zoo:tournament', kind: 'tournament-unlocks-complete', at, clock },
      async ({ session }) => {
        await Tournament.updateOne({ _id: event._id }, { $set: { reservationsReleased: true } }, { session });
        return { result: { released: true } };
      });
  }
}

async function processTournament(at = new Date(), clock = Date.now) {
  if (!featureEnabled('TOURNAMENT')) return;
  const window = schedule(at);
  if (+at >= +window.opensAt && !await Tournament.exists({ _id: window._id })) await ensure(window, at, clock);
  const due = await Tournament.find({ opensAt: { $exists: true }, $or: [
    { status: 'registration', closesAt: { $lte: at } }, { status: 'ready', startsAt: { $lte: at } },
  ] }).sort({ startsAt: 1 }).select('_id').limit(2).lean();
  for (const event of due) await stepTournament(event._id, { at, clock });
  const release = await Tournament.find({ opensAt: { $exists: true }, status: { $in: ['ready', 'finished', 'cancelled'] },
    reservationsReleased: { $ne: true } }).sort({ startsAt: 1 }).limit(3).lean();
  for (const event of release) await releaseReservations(event, at, clock);
}

async function finalImage(eventId) {
  requireZoo(featureEnabled('TOURNAMENT'), 'disabled');
  return sessionTransaction(Tournament.db.db, async session => {
    await fenceWrite(Tournament.db.db, 'zoo:tournament-image', session);
    const event = await Tournament.findOneAndUpdate({ _id: eventId, status: 'finished', imageClaimed: { $ne: true } },
      { $set: { imageClaimed: true } }, { session });
    if (!event?.finalRecord) return null;
    return BattleRecord.findById(event.finalRecord).session(session).lean();
  });
}

module.exports = { schedule, tournamentJoin, selectBracket, resolveGame, stepTournament, processTournament, finalImage };
