'use strict';

const { config } = require('../../data/zoo/config');
const { active, byRank, byId } = require('../../data/zoo/catalog');
const { addProfileExp, addBattleExpReward, updateQuestProgress } = require('../../models/User');
const { UniqueInstance } = require('../../models/ZooUnique');
const { BattleRecord, BattleReplay, BattleChallenge } = require('../../models/ZooBattle');
const { transact, playerOperation, loadPlayer, savePlayer, requireZoo } = require('./store');
const { progress, myanmarDay } = require('./unique');
const { transactionTelemetry } = require('./telemetry');
const { simulate, STRATEGIES } = require('./battle');
const { integer } = require('./random');
const { safeAdd } = require('./rules');
const { rules, finalEnabled, qualifyingPve } = require('./finalRules');

const battle = config.battle;

async function teamIds(user, entries, session) {
  const zoo = user.zooV2;
  requireZoo(entries.length === 3, 'invalid-team');
  const selected = [];
  for (const entry of entries) {
    if (Object.hasOwn(byId, entry) && byId[entry].kind !== 'unique') {
      requireZoo(zoo.owned[entry] > 0, 'invalid-team');
      selected.push(entry);
    } else {
      const serial = await UniqueInstance.findOne({ _id: entry, owner: user.userId, escrow: null }).session(session).lean();
      requireZoo(serial, 'invalid-team');
      selected.push(serial.speciesId);
    }
  }
  requireZoo(new Set(selected).size === 3 && selected.filter(id => byId[id].kind === 'unique').length <= 1, 'invalid-team');
  return selected;
}

async function setTeam(action, entries) {
  return playerOperation({ ...action, kind: 'battle-team' }, async (user, zoo, { session }) => {
    if (entries.length) await teamIds(user, entries, session);
    zoo.team = entries;
    return { result: { team: zoo.team } };
  });
}

async function setStrategy(action, strategy) {
  const value = STRATEGIES.find(option => option.toLowerCase() === strategy?.toLowerCase());
  requireZoo(value, 'invalid-strategy');
  return playerOperation({ ...action, kind: 'battle-strategy' }, (_user, zoo) => {
    zoo.strategy = value;
    return { result: { strategy: value } };
  });
}

function daily(user, at) {
  const day = myanmarDay(at);
  if (user.zooV2.battleDay?.date !== day) user.zooV2.battleDay = { date: day, coins: 0, exp: 0, crates: 0, opponents: {} };
  return user.zooV2.battleDay;
}

function battleCrate(user, at, mode, rng) {
  if (!finalEnabled()) return 0;
  const day = daily(user, at);
  if ((day.crates ?? 0) >= battle.crateCap) return 0;
  if (mode !== 'dailyBoss' && !(rng() < rules.crateRates[mode])) return 0;
  day.crates = (day.crates ?? 0) + 1;
  user.boxes = safeAdd(user.boxes, 1);
  return 1;
}

async function persist(id, mode, players, inputs, simulation, context, corePve = false) {
  const { events, ...outcome } = simulation;
  const { session, at, entropy } = context;
  const record = { _id: id, players, mode, at, inputs, outcome, version: outcome.version, seed: entropy };
  const replay = { _id: id, events, expiresAt: new Date(+at + 7 * 86400000) };
  if (corePve && at instanceof Date && Number.isFinite(+at) && Number.isFinite(+replay.expiresAt)) {
    // Core PvE builds the entire record and replay from the validated action
    // and simulator. Both inserts still participate in reward settlement.
    const options = { session, ignoreUndefined: true };
    await BattleRecord.collection.insertOne(record, options);
    await BattleReplay.collection.insertOne(replay, options);
  } else {
    await BattleRecord.create([record], { session });
    await BattleReplay.create([replay], { session });
  }
  return outcome;
}

function opponent(playerIds, scale, rng) {
  const source = playerIds.map(id => byId[id]);
  const rivals = [];
  for (const animal of source) {
    const pool = (byRank[animal.rank] ?? []).filter(candidate => !rivals.includes(candidate.id));
    const available = pool.length ? pool : active.filter(candidate => !rivals.includes(candidate.id));
    rivals.push(available[integer(0, available.length - 1, rng)].id);
  }
  return { ids: rivals, scale, level: 1 };
}

async function pve(action, mode, training = false) {
  requireZoo(Object.hasOwn(battle.pve, mode), 'invalid-difficulty');
  return playerOperation({ ...action, kind: training ? 'training' : 'battle-pve' }, async (user, zoo, context) => {
    const { at, rng, entropy, session } = context;
    const [minimum, scale, minExp, maxExp, winCoins] = battle.pve[mode];
    requireZoo(training || user.battleLevel >= minimum, 'difficulty-locked');
    requireZoo(+at >= (zoo.nextPveAt || 0), 'battle-cooldown');
    const ids = await teamIds(user, zoo.team, session);
    const player = { ids, level: user.battleLevel, strategy: zoo.strategy };
    const inputs = [player, opponent(ids, scale, rng)];
    const canQualify = require('./unique').eligible(user, zoo);
    const started = performance.now();
    const simulation = simulate(...inputs, { seed: entropy, trace: true });
    if (transactionTelemetry.hasSubscribers) transactionTelemetry.publish({ simulationMs: performance.now() - started });
    zoo.nextPveAt = +at + battle.pveCooldown;
    const before = user.balance;
    const result = { id: action.id, coins: 0, battleExp: 0, profileExp: 0 };
    if (!training && simulation.winner !== null) {
      const win = simulation.winner === 0;
      result.profileExp = addProfileExp(user, win ? 15 : 3, at).addedExp;
      if (win) {
        const cap = daily(user, at);
        result.battleExp = Math.min(integer(minExp, maxExp, rng), battle.expCap - cap.exp);
        result.coins = Math.min(winCoins, battle.coinCap - cap.coins);
        cap.exp += result.battleExp;
        cap.coins += result.coins;
        user.balance = safeAdd(user.balance, result.coins);
        if (result.battleExp) result.levelUpText = addBattleExpReward(user, result.battleExp).levelUpText;
        updateQuestProgress(user, 'battleWin', 1, at);
        if (qualifyingPve(mode, player.level)) {
          zoo.qualifyingPveWins = safeAdd(zoo.qualifyingPveWins ?? 0, 1);
          if (canQualify) {
            progress(zoo, at, 'pve');
            await require('./uniqueActivities').eventActivity(user, context, 'pve');
          }
        }
        result.crates = battleCrate(user, at, mode, rng);
      }
    }
    result.outcome = await persist(action.id, training ? 'training' : mode, [user.userId], inputs, simulation, context, !finalEnabled());
    return { result, mintedCoins: user.balance - before };
  });
}

async function challenge(action, opponentId) {
  requireZoo(opponentId && opponentId !== action.actor, 'invalid-counterparty');
  return transact({ ...action, kind: 'battle-challenge' }, async context => {
    const actor = await loadPlayer(action.actor, context.session);
    const other = await loadPlayer(opponentId, context.session);
    await teamIds(actor, actor.zooV2.team, context.session);
    await teamIds(other, other.zooV2.team, context.session);
    await BattleChallenge.create([{ _id: action.id, from: action.actor, to: opponentId,
      expiresAt: new Date(+context.now() + 60000) }], { session: context.session });
    return { result: { id: action.id } };
  });
}

async function acceptChallenge(action, id) {
  return transact({ ...action, kind: 'battle-casual' }, async context => {
    const { session, entropy, at } = context;
    const invite = await BattleChallenge.findOneAndUpdate({
      _id: id, to: action.actor, expiresAt: { $gt: context.now() }, acceptedAt: { $exists: false },
    }, { $set: { acceptedAt: at } }, { session });
    requireZoo(invite, 'offer-unavailable');
    context.expectBefore(invite.expiresAt, 'offer-unavailable');
    const others = [await loadPlayer(invite.from, session), await loadPlayer(invite.to, session)];
    const inputs = [];
    for (const user of others) {
      requireZoo(+at >= (user.zooV2.nextPvpAt || 0), 'battle-cooldown');
      user.zooV2.nextPvpAt = +at + battle.pvpCooldown;
      inputs.push({ ids: await teamIds(user, user.zooV2.team, session), level: user.battleLevel, strategy: user.zooV2.strategy });
    }
    const simulation = simulate(...inputs, { seed: entropy, trace: true });
    let mintedCoins = 0;
    const crates = [0, 0];
    for (const [index, user] of others.entries()) {
      const rival = others[1 - index].userId;
      const cap = daily(user, at);
      cap.opponents ??= {};
      if (simulation.winner !== null && (cap.opponents[rival] ?? 0) < battle.sameOpponentCap) {
        cap.opponents[rival] = (cap.opponents[rival] ?? 0) + 1;
        const before = user.balance;
        addProfileExp(user, simulation.winner === index ? 20 : 5, at);
        if (simulation.winner === index) crates[index] = battleCrate(user, at, 'casual', context.rng);
        mintedCoins = safeAdd(mintedCoins, user.balance - before);
      }
      await savePlayer(user, session);
    }
    const outcome = await persist(action.id, 'casual', others.map(user => user.userId), inputs, simulation, context);
    return { result: { id: action.id, outcome, crates }, mintedCoins };
  });
}

function searchLimits(wait) {
  return battle.search.find(([end]) => wait < end) ?? null;
}

function matchesRanked(left, right, wait, protection) {
  const bounds = searchLimits(wait);
  return Boolean(bounds && protection(left, right) && Math.abs(left.elo - right.elo) <= bounds[1] &&
    Math.abs(left.cpr - right.cpr) <= Math.min(left.cpr, right.cpr) * bounds[2]);
}

const softReset = old => battle.initialRating + 0.5 * (old - battle.initialRating);
function elo(own, rival, outcome) {
  return Math.round(own + battle.k * (outcome - 1 / (1 + 10 ** ((rival - own) / 400))));
}

module.exports = { BattleRecord, BattleReplay, setTeam, setStrategy, pve, challenge, acceptChallenge,
  searchLimits, matchesRanked, softReset, elo, teamIds, persist, daily, battleCrate };
