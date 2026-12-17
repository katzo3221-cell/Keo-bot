'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const { User, authorizationFields, getUser } = require('../models/User');
const LuckEvent = require('../models/LuckEvent');
const { generator } = require('../utils/zoo/random');
const { catchCount, rollRank, speciesForRank } = require('../utils/zoo/rules');
const { ZooError, Operation } = require('../utils/zoo/store');
const { initZoo } = require('../utils/zoo/startup');
const cutover = require('../utils/zoo/cutover');
const { config } = require('../data/zoo/config');
const catalog = require('../data/zoo/catalog');
const { newState } = require('../utils/zoo/migration');
const hunting = require('../utils/zoo/hunting');
const trading = require('../utils/zoo/trading');
const { commerceEnvironment } = require('../scripts/test-support/zoo-commerce.cjs');
const unique = require('../utils/zoo/unique');
const battle = require('../utils/zoo/battleService');
const { UniqueInstance, UniqueSeason } = require('../models/ZooUnique');

const uri = process.env.ZOO_TEST_MONGO_URI;
const allowed = /^mongodb:\/\/(?:127\.0\.0\.1|localhost):27017\/zoo_v2_test\?replicaSet=rs0(?:&directConnection=true)?$/.test(uri ?? '');
if (uri && !allowed) throw new Error('Zoo integration tests require an isolated local replica set');
const database = `zoo_v2_test_${randomUUID().replaceAll('-', '')}`;
const at = new Date('2026-12-14T02:00:00.000Z');
const testing = (name, fn) => test(name, { skip: !allowed, timeout: 30000 }, fn);

before(async () => {
  if (!allowed) return;
  await mongoose.connect(uri, { dbName: database, serverSelectionTimeoutMS: 6000 });
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  assert.equal(hello.setName, 'rs0');
  await User.init();
  await LuckEvent.init();
  await initZoo();
  await cutover.prepare(mongoose.connection.db);
  await cutover.activate(mongoose.connection.db, await cutover.checkpoint(mongoose.connection.db));
});

after(async () => {
  if (!allowed || mongoose.connection.readyState !== 1) return;
  try {
    if (mongoose.connection.name === database) await mongoose.connection.dropDatabase();
  } finally {
    await mongoose.disconnect();
  }
});

const action = (actor, entropy = 'zoo-test-action', timestamp = at) => ({ actor, id: randomUUID(), entropy, at: timestamp, clock: () => +timestamp });
const read = id => User.findOne({ userId: id }).lean();
const successes = settled => settled.filter(result => result.status === 'fulfilled');
function code(error) {
  return candidate => candidate instanceof ZooError && candidate.code === error;
}

async function player(modifiers = {}, state = {}) {
  const id = new mongoose.Types.ObjectId();
  const earlier = new mongoose.Types.ObjectId('69200000' + id.toHexString().slice(8));
  const zooV2 = Object.assign(newState(true), state);
  const uuid = id.toHexString();
  const record = await User.create({ _id: earlier, userId: uuid, rulesAcceptedVersion: 1, lang: 'en',
    level: 15, balance: 50000, battleLevel: 1, zooV2, ...modifiers });
  return record.userId;
}

testing('command account lookup checks cutover identity and preserves scoped and hydrated views', async () => {
  const id = await player({ isBanned: true });
  const db = mongoose.connection.db;
  const marker = await cutover.control(db);
  assert.equal(await cutover.readCommandPlayer(db, randomUUID(), User.collection.name, id), null);
  const unknown = await cutover.readCommandPlayer(db, marker.id, User.collection.name, randomUUID(), authorizationFields);
  assert.deepEqual(unknown, {});
  const scoped = await cutover.readCommandPlayer(db, marker.id, User.collection.name, id, authorizationFields);
  assert.deepEqual(scoped.player.zooV2, { version: 2 });
  assert.equal(scoped.player.isBanned, true);
  assert.equal(Object.hasOwn(scoped.player, 'balance'), false);
  const projection = { ...authorizationFields, 'zooV2.team': 1 };
  const view = await cutover.readCommandPlayer(db, marker.id, User.collection.name, id, projection);
  const lean = await getUser(id, 'Fixture', { commandRead: view, projection });
  assert.deepEqual(lean.zooV2, { version: 2, team: [] });
  assert.equal(lean instanceof User, false);
  const full = await cutover.readCommandPlayer(db, marker.id, User.collection.name, id);
  const hydrated = await getUser(id, 'Fixture', { commandRead: full });
  assert.ok(hydrated instanceof User);
  assert.equal(hydrated.balance, 50000);
  assert.equal(hydrated.isBanned, true);
});

testing('a projected core settlement can replay for its original actor after the player record is removed', async () => {
  const id = await player();
  const run = action(id);
  const outcome = await hunting.hunt(run);
  await User.deleteOne({ userId: id });
  assert.deepEqual(await hunting.hunt(run), outcome);
  const stranger = await player();
  await assert.rejects(hunting.hunt({ ...run, actor: stranger }), code('operation-conflict'));
  assert.equal(await Operation.countDocuments({ _id: run.id }), 1);
});

testing('a projected hunt applies only the luck events active at the fixed settlement time', async () => {
  const id = await player();
  await LuckEvent.insertMany([
    ...Array.from({ length: 100 }, (_, i) => ({ actorId: `active-${i}`, targetId: id, delta: 1, expiresAt: new Date(+at + 86400000) })),
    ...Array.from({ length: 200 }, (_, i) => ({ actorId: `expired-${i}`, targetId: id, delta: -1, expiresAt: new Date(+at - 1) })),
    ...Array.from({ length: 200 }, (_, i) => ({ _id: mongoose.Types.ObjectId.createFromTime(Math.floor((+at - 2 * 86400000) / 1000) - i),
      actorId: `historical-${i}`, targetId: id, delta: -1 })),
  ]);
  function caught(entropy, social) {
    const rng = generator(entropy);
    const { pity } = newState(true);
    return Array.from({ length: catchCount(undefined, undefined, rng) }, () =>
      speciesForRank(rollRank(pity, { clover: 0, social }, rng), '01', undefined, rng).id);
  }
  const entropy = Array.from({ length: 1000 }, (_, i) => `projected-luck-${i}`).find(seed =>
    `${caught(seed, 0.10)}` !== `${caught(seed, 0)}` && `${caught(seed, 0.10)}` !== `${caught(seed, -0.10)}`);
  assert.ok(entropy);
  assert.deepEqual((await hunting.hunt(action(id, entropy))).caught, caught(entropy, 0.10));
});

testing('real concurrent hunting settles one cooldown, one coin charge, counters, gear and drop cap', async () => {
  const state = newState(true);
  state.huntsSinceVerification = 99;
  state.equipped.clover = { code: '017', durability: 1 };
  state.equipped.net = { code: '027', durability: 8 };
  state.equipped.crystal = { code: '037', durability: 4 };
  const id = await player({ dailyHuntItemCount: 5, dailyHuntItemDate: '2026-12-14' }, state);
  const first = action(id);
  const results = await Promise.allSettled([hunting.hunt(first), hunting.hunt(action(id))]);
  assert.equal(successes(results).length, 1, results.filter(result => result.reason).map(result => result.reason).join(', '));
  const winner = successes(results)[0].value;
  assert.ok(winner.caught.length >= 7 && winner.caught.length <= 10);
  assert.equal(winner.drop, null);
  assert.equal(winner.verification, true);
  assert.ok(winner.warnings.some(item => item.code === '017' && item.durability === 0));
  let user = await read(id);
  assert.equal(user.balance, 49990);
  assert.equal(user.exp, 10);
  assert.equal(user.zooV2.totalHunts, 1);
  assert.equal(user.zooV2.totalAnimalRolls, winner.caught.length);
  assert.equal(user.zooV2.equipped.net.durability, 7);
  assert.equal(user.zooV2.equipped.crystal.durability, 3);
  assert.equal(user.zooV2.equipped.clover, undefined);
  assert.equal(user.dailyQuests.hunt, 1);
  assert.equal(user.zooV2.shardTasks.hunts, 1);

  await hunting.verify(action(id), 1);
  user = await read(id);
  assert.equal(user.zooV2.huntsSinceVerification, 0);
  assert.equal(user.zooV2.totalHunts, 1);
  assert.equal(user.amvLocked, false);
  const successfulAction = results[0].status === 'fulfilled' ? first : null;
  if (successfulAction) assert.deepEqual(await hunting.hunt(successfulAction), winner);
  assert.equal((await read(id)).balance, 49990);
});

testing('real concurrent protected sales and duplicate claims settle once', async () => {
  const discoveries = Object.fromEntries(catalog.active.slice(0, 12).map(animal => [animal.id, { source: 'test', at: null }]));
  const id = await player({}, { owned: { ant: 3, lion: 2, fairy: 2 }, discoveries, team: ['ant'], locks: { ant: 1 } });
  const sold = await Promise.allSettled([
    hunting.sell(action(id), { id: 'ant', count: 2, confirmed: true }),
    hunting.sell(action(id), { id: 'ant', count: 2, confirmed: true }),
  ]);
  assert.equal(successes(sold).length, 1);
  await assert.rejects(hunting.sell(action(id), { id: 'ant', count: 1, confirmed: true }), code('protected-quantity'));
  await assert.rejects(hunting.sell(action(id), { id: 'fairy', count: 1, confirmed: true }), code('legacy-confirmation'));
  await assert.rejects(hunting.sell(action(id), { smart: true }), code('nothing-to-sell'));
  const claims = await Promise.allSettled([
    hunting.claimCollection(action(id), 'milestone-10'), hunting.claimCollection(action(id), 'milestone-10'),
  ]);
  assert.equal(successes(claims).length, 1);
  let user = await read(id);
  assert.deepEqual(user.zooV2.claimed, ['milestone-10']);
  assert.equal(user.zooV2.owned.ant, 1);
  assert.equal(user.balance, 51010);
  const bought = action(id);
  await hunting.buyEquipment(bought, '011', 2);
  await hunting.equipItem(action(id), 'bow');
  await hunting.buyEquipment(action(id), '022');
  await hunting.equipItem(action(id), '022');
  user = await read(id);
  assert.equal(user.zooV2.equipped.clover.code, '011');
  assert.equal(user.zooV2.equipment['011']['20'], 1);
});

testing('real market escrow prevents double sale and uses cumulative tax on partial fills', async t => {
  commerceEnvironment(t);
  const seller = await player({}, { owned: { ant: 2 }, totalHunts: 100 });
  const buyer = await player({}, { totalHunts: 100 });
  const other = await player({}, { totalHunts: 100 });
  const first = action(seller);
  const [listing] = await Promise.all([
    trading.makeListing(first, 'market', { id: 'ant', quantity: 2 }, 1),
    trading.makeListing(first, 'market', { id: 'ant', quantity: 2 }, 1),
  ]);
  await assert.rejects(hunting.sell(action(seller), { id: 'ant', count: 1, confirmed: true }), code('protected-quantity'));
  await assert.rejects(trading.purchase(action(seller), listing.id, 1), code('invalid-purchase'));
  const buy = action(buyer);
  const fills = await Promise.all([
    trading.purchase(buy, listing.id, 1), trading.purchase(action(other), listing.id, 1),
  ]);
  assert.equal(fills.reduce((total, fill) => total + fill.tax, 0), 1);
  assert.equal((await trading.purchase(buy, listing.id, 1)).tax, fills[0].tax);
  assert.equal((await read(seller)).balance, 50001);
  assert.equal((await read(buyer)).zooV2.owned.ant, 1);
  assert.equal((await read(other)).zooV2.discoveries.ant.source, 'trade');
  assert.equal((await trading.Offer.findById(listing.id)).status, 'settled');
});

testing('real trades invalidate stale consent and settle offered assets only after both final confirmations', async t => {
  commerceEnvironment(t);
  const a = await player({}, { owned: { fairy: 2 }, totalHunts: 100 });
  const b = await player({}, { owned: { tiger: 2 }, totalHunts: 100 });
  const deal = await trading.createTrade(action(a), b, { animals: { fairy: 1 } });
  await trading.tradeStep(action(a), deal.id, 'accept', 1);
  await trading.tradeStep(action(b), deal.id, 'accept', 1);
  await trading.tradeStep(action(b), deal.id, 'offer', 1, { animals: { tiger: 1 }, coins: 100 });
  await assert.rejects(trading.tradeStep(action(a), deal.id, 'confirm', 1), code('stale-offer'));
  await assert.rejects(trading.tradeStep(action(a), deal.id, 'confirm', 2), code('trade-not-accepted'));
  await Promise.all([trading.tradeStep(action(a), deal.id, 'accept', 2), trading.tradeStep(action(b), deal.id, 'accept', 2)]);
  await Promise.all([trading.tradeStep(action(a), deal.id, 'confirm', 2), trading.tradeStep(action(b), deal.id, 'confirm', 2)]);
  assert.equal((await read(a)).balance, 50098);
  assert.equal((await read(b)).balance, 49900);
  assert.equal((await read(b)).zooV2.owned.fairy, 1);
  assert.equal((await read(a)).zooV2.owned.tiger, 1);
});

testing('real auctions refund outbid coins, extend and recover expired escrow exactly once', async t => {
  commerceEnvironment(t);
  const seller = await player({}, { owned: { lion: 1 }, totalHunts: 100 });
  const bidder = await player({}, { totalHunts: 100 });
  const winner = await player({}, { totalHunts: 100 });
  const listing = await trading.makeListing(action(seller), 'auction', { id: 'lion', quantity: 1 }, 100, 1);
  await trading.bid(action(bidder), listing.id, 100);
  await assert.rejects(trading.close(action(seller), 'auction', listing.id), code('auction-has-bid'));
  await assert.rejects(trading.bid(action(winner), listing.id, 104), code('invalid-bid'));
  const late = new Date(+at + 3590000);
  const bid = await trading.bid(action(winner, 'bid', late), listing.id, 105);
  assert.equal(+bid.expiresAt, +late + 120000);
  assert.equal((await read(bidder)).balance, 50000);
  await Promise.all([trading.recoverExpired(new Date(+bid.expiresAt + 1), 25, { clock: () => +bid.expiresAt + 1 }),
    trading.recoverExpired(new Date(+bid.expiresAt + 1), 25, { clock: () => +bid.expiresAt + 1 })]);
  assert.equal((await trading.Offer.findById(listing.id)).status, 'settled');
  assert.equal((await read(winner)).zooV2.owned.lion, 1);
  assert.equal((await read(winner)).balance, 49895);
  assert.equal((await read(seller)).balance, 50096);
});

testing('concurrent real crafting cannot exceed one account craft or Season 1 allocation', async t => {
  commerceEnvironment(t);
  await unique.initializeSeason(new Date(+at - 86400000), new Date(+at + 90 * 86400000));
  const discoveries = Object.fromEntries(catalog.active.slice(0, 60).map(({ id }) => [id, { source: 'test' }]));
  const players = [];
  for (let n = 0; n < 11; n++) players.push(await player({}, { shards: 2000, discoveries, totalHunts: 100 }));
  const attempts = await Promise.allSettled([...players, players[0]].map(id => unique.craft(action(id))));
  assert.equal(successes(attempts).length, 10, attempts.filter(result => result.reason).map(result => result.reason).join(', '));
  const instances = await UniqueInstance.find({ method: 'shard' }).lean();
  assert.equal(new Set(instances.map(row => row._id)).size, 10);
  assert.equal(new Set(instances.map(row => row.owner)).size, 10);
  for (const id of players) assert.equal((await read(id)).zooV2.shards, instances.some(row => row.owner === id) ? 1000 : 2000);
  const season = await UniqueSeason.findById(1).lean();
  for (const animal of catalog.unique) assert.equal(season.counts[animal.id]?.shard ?? 0, config.allocations[animal.id][2]);

  const serial = instances[0];
  const recipient = players.find(id => id !== serial.owner);
  const listing = await trading.makeListing(action(serial.owner), 'market', { serial: serial._id, quantity: 1 }, 1000);
  await trading.purchase(action(recipient), listing.id, 1);
  assert.equal((await UniqueInstance.findById(serial._id)).owner, recipient);
  assert.equal((await UniqueSeason.findById(1).lean()).counts[serial.speciesId].shard, config.allocations[serial.speciesId][2]);
});

testing('crate opening and shard claims are bounded and idempotent on a real replica set', async () => {
  const id = await player({ boxes: 20, level: 15 }, { discoveries: Object.fromEntries(catalog.active.slice(0, 60).map(({ id }) => [id, { source: 'test' }])), pity: { L: 110, M: 1000, DV: 900 },
    shardTasks: { day: '2026-12-14', hunts: 50, pve: 5, claims: [], awarded: 0 } });
  await assert.rejects(hunting.openCrates(action(id), 11), code('crate-limit'));
  const opening = action(id);
  const results = await Promise.all([hunting.openCrates(opening, 10), hunting.openCrates(opening, 10)]);
  assert.deepEqual(results[0], results[1]);
  assert.equal((await read(id)).boxes, 10 + (results[0].levelUpText ? 1 : 0));
  assert.deepEqual((await read(id)).zooV2.pity, { L: 110, M: 1000, DV: 900 });
  const claims = await Promise.allSettled([
    unique.claimTask(action(id), 'hunts'), unique.claimTask(action(id), 'hunts'), unique.claimTask(action(id), 'pve'),
  ]);
  assert.equal(successes(claims).length, 2);
  assert.equal((await read(id)).zooV2.shards, 20);
});

testing('real battle settlement survives rendering and attachment failures without reissuing rewards', async t => {
  const id = await player({}, { owned: { ant: 1, tiger: 1, snail: 1 }, team: ['ant','tiger','snail'] });
  const run = { ...action(id), id: `zoo:${randomUUID()}` };
  const outcome = await battle.pve(run, 'easy');
  const before = await read(id);
  const { replacements } = require('../commands/zoo/v2');
  const command = replacements.find(entry => entry.names[0] === 'battle');
  const replies = [];
  const message = { id: run.id.slice(4), author: { id }, mentions: { users: { first: () => null } },
    async reply(payload) {
      replies.push(payload);
      if (payload.files) throw Object.assign(new Error('fixture attachment failure'), { code: 50013 });
    },
  };
  const canvas = require('@napi-rs/canvas');
  const failedCanvas = t.mock.method(canvas, 'createCanvas', () => { throw new Error('fixture render failure'); });
  await command.execute(message, ['solo', 'easy'], before);
  failedCanvas.mock.restore();
  await command.execute(message, ['solo', 'easy'], before);
  assert.equal(replies.length, 3);
  assert.equal(replies[0].files, undefined);
  assert.equal(replies[1].files[0].name, 'battle.png');
  assert.deepEqual(replies[2], replies[0]);
  assert.equal(replies[1].content, replies[0].content);
  assert.deepEqual(await battle.pve(run, 'easy'), outcome);
  assert.equal((await read(id)).balance, before.balance);
  assert.equal(await battle.BattleRecord.countDocuments({ _id: run.id }), 1);
  assert.equal(await battle.BattleReplay.countDocuments({ _id: run.id }), 1);
  assert.equal(await Operation.countDocuments({ _id: run.id }), 1);
  const record = await battle.BattleRecord.findById(run.id).lean();
  const replay = await battle.BattleReplay.findById(run.id).lean();
  const { events, ...recomputed } = require('../utils/zoo/battle').simulate(...record.inputs,
    { seed: record.seed, trace: true, version: record.version });
  assert.deepEqual(recomputed, outcome.outcome);
  assert.deepEqual(record.outcome, outcome.outcome);
  assert.deepEqual(replay.events, JSON.parse(JSON.stringify(events)));
  assert.equal(+replay.expiresAt, +run.at + 7 * 86400000);
  const mongooseReplay = await battle.BattleReplay.create({ ...replay, _id: `${run.id}:shape`, events });
  assert.deepEqual((await battle.BattleReplay.findById(mongooseReplay._id).lean()).events, replay.events);
});

testing('real mint races cannot exceed the separate hunt allocation or reuse serials', async () => {
  const { playerOperation } = require('../utils/zoo/store');
  const discoveries = Object.fromEntries(catalog.active.slice(0, 60).map(({ id }) => [id, { source: 'test' }]));
  const id = await player({}, { discoveries });
  const attempts = await Promise.all(Array.from({ length: 22 }, (_, i) =>
    playerOperation({ ...action(id, `mint:${i}`), kind: 'test-hunt-mint' }, async (user, zoo, ctx) => ({
      result: { instance: await unique.mint(user, zoo, ctx, 'hunt', `test-mint:${i}`) },
    }))));
  assert.equal(attempts.filter(result => result.instance).length, 20);
  const records = await UniqueInstance.find().lean();
  assert.equal(records.length, 30);
  assert.equal(new Set(records.map(row => row._id)).size, 30);
  for (const animal of catalog.unique) {
    assert.equal(records.filter(row => row.speciesId === animal.id && row.method === 'hunt').length,
      config.allocations[animal.id][0]);
  }
});

testing('real ranked settlement requires two actual queued test accounts and awards rating once', async () => {
  const ranked = require('../utils/zoo/ranked');
  const state = { owned: { ant: 1, tiger: 1, snail: 1 }, team: ['ant','tiger','snail'] };
  const a = await player({}, state);
  const b = await player({}, state);
  const policy = { seasonStart: +at - 86400000, maxRankGap: 1, maxIndividualGap: 0.15 };
  await ranked.participate(action(a), 'join', policy);
  await ranked.participate(action(b), 'join', policy);
  const settle = action(a);
  const match = await ranked.search(settle, policy);
  assert.equal(match.status, 'matched');
  assert.equal(match.rating[0] + match.rating[1], 2000);
  assert.ok(match.outcome.rounds <= 12);
  const record = await battle.BattleRecord.findById(match.id).lean();
  assert.deepEqual(record.players, [a,b]);
  await assert.rejects(ranked.search(action(a), policy), code('ranked-queue-expired'));
});

testing('closed commerce blocks direct mutations while personal access and escrow recovery remain available', async t => {
  commerceEnvironment(t);
  const seller = await player({}, { owned: { ant: 8, lion: 2 }, totalHunts: 100 });
  const buyer = await player({}, { totalHunts: 100 });
  const winner = await player({}, { totalHunts: 100 });
  const outsider = await player({ rulesAcceptedVersion: 0 }, { totalHunts: 100 });
  const serial = '1:aurorastag:901';
  await UniqueInstance.create({ _id: serial, speciesId: 'aurorastag', owner: seller, originalOwner: seller,
    season: 1, serial: 901, method: 'fixture', mintedAt: at });
  t.after(() => UniqueInstance.deleteOne({ _id: serial }));
  const opening = action(seller);
  const direct = await trading.createTrade(opening, buyer, { animals: { ant: 1 }, coins: 25, serials: [serial] });
  await trading.tradeStep(action(buyer), direct.id, 'offer', 1, { coins: 44 });
  await trading.tradeStep(action(buyer), direct.id, 'accept', 2);
  await trading.tradeStep(action(seller), direct.id, 'accept', 2);
  await trading.tradeStep(action(seller), direct.id, 'confirm', 2);
  const market = await trading.makeListing(action(seller), 'market', { id: 'ant', quantity: 2 }, 90);
  const cancelled = await trading.makeListing(action(seller), 'market', { id: 'ant', quantity: 1 }, 90);
  const auction = await trading.makeListing(action(seller), 'auction', { id: 'lion', quantity: 1 }, 100, 1);
  await trading.bid(action(buyer), auction.id, 100);
  const lastBid = action(winner);
  const winning = await trading.bid(lastBid, auction.id, 105);
  await assert.rejects(trading.createTrade(action(seller), outsider, { coins: 1 }), code('account-unavailable'));

  process.env.ZOO_V2_TRADING = '0';
  const userIds = [seller, buyer, winner];
  const balances = () => Promise.all(userIds.map(read));
  const offers = () => trading.Offer.find({ _id: { $in: [direct.id, market.id, cancelled.id, auction.id] } }).sort('_id').lean();
  const before = await balances();
  const held = await offers();
  const receiptCount = await Operation.countDocuments({ actor: { $in: userIds } });
  const fences = () => mongoose.connection.db.collection('zoo_cutover').find({ _id: /^writer:/ }).sort('_id').toArray();
  const beforeFences = await fences();
  for (const attempt of [
    () => trading.createTrade(action(seller), buyer, { coins: 500 }),
    () => trading.tradeStep(action(buyer), direct.id, 'offer', 2, { coins: 100 }),
    () => trading.tradeStep(action(buyer), direct.id, 'accept', 2),
    () => trading.tradeStep(action(buyer), direct.id, 'confirm', 2),
    () => trading.makeListing(action(seller), 'market', { id: 'ant', quantity: 1 }, 1),
    () => trading.purchase(action(buyer), market.id, 1),
    () => trading.makeListing(action(seller), 'auction', { id: 'lion', quantity: 1 }, 1, 1),
    () => trading.bid(action(buyer), auction.id, 120),
  ]) await assert.rejects(attempt(), code('trading-disabled'));
  assert.deepEqual(await trading.createTrade(opening, buyer, { coins: 500 }), direct);
  assert.deepEqual(await trading.bid(lastBid, auction.id, 120), winning);
  await assert.rejects(trading.createTrade({ ...opening, actor: buyer }, seller, {}), code('operation-conflict'));
  assert.deepEqual(await balances(), before);
  assert.deepEqual(await offers(), held);
  assert.deepEqual(await fences(), beforeFences);
  assert.equal(await Operation.countDocuments({ actor: { $in: userIds } }), receiptCount);
  assert.equal((await UniqueInstance.findById(serial).lean()).escrow, direct.id);

  const { commands } = require('../commands/zoo/v2');
  async function view(kind, offer, viewer) {
    const command = commands.find(row => row.names.includes(kind));
    let reply;
    await command.execute({ id: randomUUID(), author: { id: viewer }, async reply(payload) { reply = payload.content; } },
      ['view', offer], { userId: viewer, lang: 'en' });
    return reply;
  }
  assert.match(await view('trade', direct.id, buyer), /open.*revision 2/s);
  assert.match(await view('market', market.id, seller), /open.*ant/);
  assert.match(await view('auction', auction.id, winner), /open.*lion/);
  assert.match(await view('auction', auction.id, outsider), /unavailable or expired/);
  await assert.rejects(trading.close(action(outsider), 'market', cancelled.id), code('offer-unavailable'));
  await assert.rejects(trading.close(action(seller), 'auction', auction.id), code('auction-has-bid'));
  await User.updateOne({ userId: seller }, { $set: { isBanned: true } });
  await assert.rejects(trading.close(action(seller), 'market', cancelled.id), code('account-unavailable'));
  await User.updateOne({ userId: seller }, { $set: { isBanned: false } });
  assert.equal((await trading.close(action(seller), 'market', cancelled.id)).status, 'cancelled');

  const end = new Date(+at + 2 * config.trade.listingMs + 3600000);
  const recover = () => trading.recoverExpired(end, 25, { clock: () => +end });
  const db = mongoose.connection.db;
  await cutover.pause(db, (await cutover.control(db)).id);
  assert.equal((await recover()).settled, 0);
  assert.equal((await UniqueInstance.findById(serial).lean()).escrow, direct.id);
  await cutover.activate(db, await cutover.checkpoint(db));

  const update = User.collection.updateOne;
  let injected = false;
  t.mock.method(User.collection, 'updateOne', function (...args) {
    if (!injected && args[1]?.$set?.zooV2) {
      injected = true;
      const error = new mongoose.mongo.MongoServerError({ code: 112, message: 'synthetic recovery write conflict' });
      error.addErrorLabel('TransientTransactionError');
      throw error;
    }
    return update.apply(this, args);
  });
  const reports = await Promise.all([recover(), recover()]);
  assert.ok(injected);
  assert.equal(reports.reduce((sum, report) => sum + report.failed, 0), 0);
  assert.equal((await recover()).settled, 0);
  const [a, b, c] = await balances();
  assert.equal(a.balance, 50096);
  assert.equal(b.balance, 50000);
  assert.equal(c.balance, 49895);
  assert.equal(a.zooV2.owned.ant, 8);
  assert.equal(a.zooV2.owned.lion, 1);
  assert.equal(c.zooV2.owned.lion, 1);
  const restored = await UniqueInstance.findById(serial).lean();
  assert.equal(restored.owner, seller);
  assert.equal(restored.escrow, null);
  assert.equal(await Operation.countDocuments({ _id: { $in: [direct.id, market.id, auction.id].map(id => 'zoo-expiry:' + id) } }), 3);
});

testing('real write migration is opt-in, leaves original data intact, and reruns without writes', async () => {
  const { promisify } = require('node:util');
  const run = promisify(require('node:child_process').execFile);
  const source = { userId: 'migration-test', balance: 54321, level: 8, exp: 300, battleLevel: 4, battleExp: 20,
    zoo: { 'နတ်သမီးလေး (Mythical)': 2, unknown: 7 }, collectedAnimals: ['ant'], items: ['bow'],
    itemUses: { bow: 6 }, battleTeam: ['fairy'], huntCount: 95 };
  const patch = { userId: 'quarantine-repair-fixture', balance: 123, level: 10, zoo: { worm: '15', ant: 7 },
    items: ['sword2'], itemUses: { sword2: 31 }, zooV2: { ...newState(true), owned: { ant: 2 },
      claimed: ['milestone-10'], totalHunts: 20, quarantine: [{ area: 'zoo', key: 'worm', value: '15' },
        { area: 'discovery', key: 'တီကောင်လေး (Common)' }, { area: 'items', key: 'sword2', value: 31 },
        { area: 'zoo', key: 'unresolved-private-key', value: 1 }] } };
  const valid = { userId: 'numeric-evidence-valid', zoo: { ant: '5' },
    storedItems: { luck1: '2' }, items: ['bow2'], itemUses: { bow2: '6' }, balance: 1234,
    zooV2: { ...newState(true), owned: { ant: 3 }, totalHunts: 42, claimed: ['milestone-10'],
      discoveries: { ant: { at, source: 'hunt' } },
      quarantine: [{ area: 'zoo', key: 'ant', value: '5' },
        { area: 'storedItems', key: 'luck1', value: '2' }, { area: 'items', key: 'bow2', value: '6' }] } };
  const blocked = { userId: 'numeric-evidence-blocked', zoo: { ant: 1, bee: '5' },
    storedItems: { luck1: '1', net1: '2' }, items: ['bow2'], itemUses: { bow2: '1', x1: '8' }, balance: 987,
    zooV2: { ...newState(true), owned: { ant: 2 }, totalHunts: 43, claimed: ['milestone-10'],
      quarantine: [{ area: 'zoo', key: 'ant', value: '5' },
        { area: 'zoo', key: 'bee', value: '5' }, { area: 'zoo', key: 'bee', value: '5' },
        { area: 'zoo', key: 'rabbit', value: '3' }, { area: 'storedItems', key: 'luck1', value: '5' },
        { area: 'storedItems', key: 'net1', value: '2' }, { area: 'storedItems', key: 'net1', value: '2' },
        { area: 'items', key: 'bow2', value: '6' }, { area: 'items', key: 'x1', value: '8' }] } };
  await mongoose.connection.db.collection('users').insertMany([source, patch, valid, blocked]);
  const environment = { ...process.env, ZOO_MIGRATION_URI: uri, ZOO_MIGRATION_DB: database };
  // The CLI reports every projection. Check the seeded row and the applied database directly.
  const script = ['scripts/zoo-migrate.js'];
  const dry = await run(process.execPath, script, { env: environment, maxBuffer: 5 * 1024 * 1024 });
  assert.match(dry.stderr, /written 0/);
  const rows = dry.stdout.trim().split('\n').map(JSON.parse);
  const worm = rows.find(row => row.migration.repairedAnimals.worm === 15);
  assert.deepEqual(worm.migration.legacyEquipment.sword2.durability,
    { status: 'recorded', source: 'itemUses', remaining: 31 });
  assert.doesNotMatch(dry.stdout, /quarantine-repair-fixture|unresolved-private-key|migration-test|userId/);
  assert.equal((await read(source.userId)).zooV2, undefined);
  const rawUsers = mongoose.connection.db.collection('users');
  for (const fixture of [valid, blocked]) {
    const raw = await rawUsers.findOne({ userId: fixture.userId });
    assert.deepEqual(raw.zooV2, fixture.zooV2);
  }
  const db = mongoose.connection.db;
  const cutoverId = (await cutover.control(db)).id;
  await cutover.pause(db, cutoverId);
  assert.equal(await cutover.readCommandPlayer(db, cutoverId, User.collection.name, source.userId), null);
  // Competing paused migration processes must re-read transactionally before
  // consuming evidence; the source records must not be credited twice.
  const applied = await Promise.all(Array.from({ length: 2 }, () =>
    run(process.execPath, [...script, '--apply'], { env: environment, maxBuffer: 5 * 1024 * 1024 })));
  assert.ok(applied.some(result => /written [1-9][0-9]*/.test(result.stderr)));
  const after = await read(source.userId);
  for (const [key, value] of Object.entries(source)) assert.deepEqual(after[key], value);
  assert.equal(after.zooV2.owned.fairy, 2);
  assert.equal(after.zooV2.equipped.clover.durability, 6);
  assert.equal(after.zooV2.discoveries.ant.at, null);
  assert.equal(after.zooV2.historicalHuntsKnown, false);
  const modern = await read(patch.userId);
  assert.deepEqual(modern.zooV2.owned, { ant: 2, worm: 15 });
  assert.deepEqual(modern.zooV2.claimed, patch.zooV2.claimed);
  assert.equal(modern.zooV2.totalHunts, 20);
  assert.equal(modern.balance, 123);
  assert.equal(modern.zooV2.legacyEquipment.sword2.equipped.durability.raw, 31);
  assert.equal(modern.zooV2.quarantine.length, 1);
  assert.deepEqual(modern.zooV2.quarantine[0], patch.zooV2.quarantine.at(-1));
  assert.equal(modern.collectedCount, 1);
  const restored = await rawUsers.findOne({ userId: valid.userId });
  assert.deepEqual(restored.zooV2.owned, { ant: 8 });
  assert.deepEqual(restored.zooV2.equipment, { '011': { 15: 2 }, '012': { 6: 1 } });
  assert.deepEqual(restored.zooV2.quarantine, []);
  assert.deepEqual(restored.zooV2.discoveries, valid.zooV2.discoveries);
  assert.deepEqual(restored.zooV2.claimed, valid.zooV2.claimed);
  assert.equal(restored.zooV2.totalHunts, valid.zooV2.totalHunts);
  for (const key of ['zoo', 'storedItems', 'items', 'itemUses', 'balance']) assert.deepEqual(restored[key], valid[key]);
  const unresolved = await rawUsers.findOne({ userId: blocked.userId });
  assert.deepEqual(unresolved.zooV2, blocked.zooV2);
  for (const key of ['zoo', 'storedItems', 'items', 'itemUses', 'balance']) assert.deepEqual(unresolved[key], blocked[key]);
  const rerun = await run(process.execPath, [...script, '--apply'], { env: environment, maxBuffer: 5 * 1024 * 1024 });
  assert.match(rerun.stderr, /written 0/);
  await cutover.activate(db, await cutover.checkpoint(db));
});

testing('Zoo metrics keep minted and burned coins, market volume and inventory valuation separate', async () => {
  const { snapshot } = require('../utils/zoo/metrics');
  const data = await snapshot(new Date(+at - 1));
  const sale = data.ledger.find(entry => entry._id === 'npc-sale');
  const market = data.ledger.find(entry => entry._id === 'market-purchase');
  assert.equal(sale.mintedCoins, '10');
  assert.equal(market.volume, '1002');
  assert.equal(market.burnedCoins, '51');
  assert.ok(Number(data.inventory.npcInventoryValue) > 0);
  assert.ok(data.equipment.some(entry => entry._id === '011' && Number(entry.stored) >= 1));
});

testing('cross-command stale legacy balance saves cannot overwrite a Zoo settlement', async () => {
  const previous = process.env.ZOO_V2_ENABLED;
  process.env.ZOO_V2_ENABLED = '1';
  try {
    const id = await player();
    const stale = await User.findOne({ userId: id });
    await hunting.buyEquipment(action(id), '011');
    stale.balance += 20;
    await assert.rejects(stale.save(), error => error.name === 'DocumentNotFoundError');
    assert.equal((await read(id)).balance, 49900);
    const fresh = await User.findOne({ userId: id });
    fresh.balance += 20;
    await fresh.save();
    assert.equal((await read(id)).balance, 49920);
  } finally {
    if (previous === undefined) delete process.env.ZOO_V2_ENABLED;
    else process.env.ZOO_V2_ENABLED = previous;
  }
});

testing('failed hunts do not charge or roll and equipment drops reset at Myanmar midnight', async () => {
  const { generator } = require('../utils/zoo/random');
  const { rollRank, speciesForRank } = require('../utils/zoo/rules');
  const id = await player({ balance: 9 }, { pity: { L: 499, M: 30, DV: 30 } });
  await assert.rejects(hunting.hunt(action(id)), code('insufficient-coins'));
  const first = await read(id);
  assert.equal(first.balance, 9);
  assert.deepEqual(first.zooV2.pity, { L: 499, M: 30, DV: 30 });
  assert.equal(first.zooV2.totalAnimalRolls, 0);

  const boundary = new Date('2026-12-14T17:30:00.000Z');
  const hunter = await player({ dailyHuntItemDate: '2026-12-14', dailyHuntItemCount: 5 });
  const entropy = Array.from({ length: 100 }, (_, index) => `daily-drop-${index}`).find(seed => {
    const rng = generator(seed);
    const rank = rollRank({ L: 0, M: 0, DV: 0 }, {}, rng);
    speciesForRank(rank, '01', undefined, rng);
    return rng() < config.hunt.equipmentChance;
  });
  assert.ok(entropy);
  const settled = await hunting.hunt(action(hunter, entropy, boundary));
  assert.ok(settled.drop);
  const account = await read(hunter);
  assert.equal(account.dailyHuntItemDate, '2026-12-15');
  assert.equal(account.dailyHuntItemCount, 1);
  assert.equal(account.zooV2.equipment[settled.drop][require('../utils/zoo/rules').equipment[settled.drop].durability], 1);
  assert.equal(Object.keys(account.zooV2.equipped ?? {}).length, 0);
});

testing('real training settles a battle record without experience, rating, shards or coins', async () => {
  const id = await player({}, { owned: { ant: 1, tiger: 1, snail: 1 }, team: ['ant','tiger','snail'] });
  const run = action(id);
  const result = await battle.pve(run, 'nightmare', true);
  assert.ok(result.outcome.rounds <= 12);
  const user = await read(id);
  assert.equal(user.balance, 50000);
  assert.equal(user.exp, 0);
  assert.equal(user.battleExp, 0);
  assert.equal(user.zooV2.shards, 0);
  assert.equal(user.zooV2.shardTasks, undefined);
  assert.equal(await require('../models/ZooRanked').RankedProfile.exists({ _id: id }), null);
  assert.equal((await battle.BattleRecord.findById(run.id)).mode, 'training');
});

testing('the collection Claim All button acknowledges owners and rejects other Discord accounts', async () => {
  const { EventEmitter, once } = require('node:events');
  const { MessageFlags } = require('discord.js');
  const { replacements } = require('../commands/zoo/v2');
  const discoveries = Object.fromEntries(catalog.active.slice(0, 10).map(animal => [animal.id, { source: 'test' }]));
  const id = await player({}, { discoveries });
  const collector = new EventEmitter();
  collector.stop = () => { collector.ended = true; collector.emit('end'); };
  const events = new EventEmitter();
  const author = { id };
  const message = {
    author, content: 'kcollection reward', id: 'test-collection-menu',
    mentions: { users: { first: () => undefined } },
    async reply(payload) {
      assert.ok(payload.components[1].toJSON().components.some(button => button.custom_id === 'zoo-collection:claim-all'));
      return { createMessageComponentCollector: () => collector, async edit(payload) { events.emit('edit', payload); } };
    },
  };
  const command = replacements.find(entry => entry.names.includes('collection'));
  await command.execute(message, ['reward'], await User.findOne({ userId: id }));
  const denied = once(events, 'denied');
  collector.emit('collect', { user: { id: 'another-discord-user' }, async reply(payload) { events.emit('denied', payload); } });
  assert.equal((await denied)[0].flags, MessageFlags.Ephemeral);
  assert.equal((await read(id)).balance, 50000);

  let deferred = false;
  const edited = once(events, 'edit');
  collector.emit('collect', {
    id: 'test-collection-claim-click', user: author, customId: 'zoo-collection:claim-all',
    isStringSelectMenu: () => false, isButton: () => true,
    async deferUpdate() { deferred = true; },
    async followUp(payload) {
      assert.ok(deferred);
      assert.equal(payload.flags, MessageFlags.Ephemeral);
      assert.match(payload.content, /1,000/);
    },
  });
  const [result] = await edited;
  assert.match(result.embeds[0].data.description, /✅ milestone-10/);
  assert.equal((await read(id)).balance, 51000);
  collector.stop();
});

testing('live migration repairs legacy numeric strings and refreshes V2 summaries without reimporting settled inventory', async t => {
  commerceEnvironment(t);
  const { migrateUser, summarizeState } = require('../utils/zoo/migration');
  const rabbit = require('../data/animals').find(animal => animal.id === 'rabbit');
  const source = { zoo: { [rabbit.name]: '5', ambiguous: '1e3' }, storedItems: { luck1: '2' },
    items: ['bow2'], itemUses: { bow2: '6' }, balance: 1000 };
  const projected = migrateUser(source).state;
  assert.deepEqual(projected.owned, { rabbit: 5 });
  assert.equal(projected.equipment['011'][15], 2);
  assert.equal(projected.equipped.clover.durability, 6);
  assert.equal(projected.quarantine[0].key, 'ambiguous');
  assert.deepEqual(summarizeState(projected), { zooCount: 5, zooValue: 75, collectedCount: 1 });

  const oldState = newState(false);
  oldState.owned.rabbit = 3;
  oldState.quarantine.push({ area: 'zoo', key: rabbit.name, value: '5' },
    { area: 'storedItems', key: 'luck1', value: '2' });
  const repaired = migrateUser({ ...source, zooV2: oldState });
  assert.equal(repaired.state.owned.rabbit, 8);
  assert.equal(repaired.state.equipment['011'][15], 2);
  assert.deepEqual(repaired.state.quarantine, []);
  assert.equal(migrateUser({ zooV2: repaired.state }).changed, false);

  const { snapshot } = require('../utils/zoo/metrics');
  const before = await snapshot(new Date(+at - 1));
  const seller = await player({ zooValue: 100 }, { ...projected, totalHunts: 100 });
  const later = await snapshot(new Date(+at - 1));
  assert.equal(Number(later.inventory.npcInventoryValue) - Number(before.inventory.npcInventoryValue), 75);
  const listing = await trading.makeListing(action(seller), 'market', { id: 'rabbit', quantity: 2 }, 100);
  const held = await snapshot(new Date(+at - 1));
  assert.equal(Number(later.inventory.npcInventoryValue) - Number(held.inventory.npcInventoryValue), 30);
  assert.equal(Number(held.inventory.inEscrow.npcInventoryValue) - Number(before.inventory.inEscrow.npcInventoryValue), 30);
  await trading.close(action(seller), 'market', listing.id);
});

testing('expiry isolates damaged escrow and rejects settlement if the deadline passes on the transaction path', async t => {
  commerceEnvironment(t);
  const earlier = new Date(+at - 2 * 86400000);
  const seller = await player({}, { owned: { ant: 3 }, totalHunts: 100 });
  const buyer = await player({}, { totalHunts: 100 });
  const deferred = await trading.makeListing(action(seller, 'early', earlier), 'market', { id: 'ant', quantity: 1 }, 5);
  await trading.Offer.create({ _id: 'oldest-quarantined-escrow', kind: 'market', status: 'open',
    seller: 'missing-fixture-account', expiresAt: new Date(+earlier - 1),
    terms: { asset: { id: 'ant' }, remaining: 1, unit: 1 } });
  process.env.ZOO_V2_TRADING = '0';
  const recovery = await trading.recoverExpired(at, 25, { clock: () => +at });
  assert.equal(recovery.failed, 1);
  assert.equal((await trading.Offer.findById(deferred.id)).status, 'expired');
  const failed = await trading.Offer.findById('oldest-quarantined-escrow').lean();
  assert.equal(failed.status, 'open');
  assert.equal(failed.recovery.code, 'migration-required');
  assert.ok(+failed.recovery.nextAt > +at);
  assert.equal((await trading.recoverExpired(at, 25, { clock: () => +at })).failed, 0);
  await trading.Offer.deleteOne({ _id: failed._id }); // synthetic malformed fixture only
  process.env.ZOO_V2_TRADING = '1';

  const later = await trading.makeListing(action(seller), 'market', { id: 'ant', quantity: 1 }, 100);
  const expiry = (await trading.Offer.findById(later.id)).expiresAt;
  let calls = 0;
  const buying = { ...action(buyer, 'cross-deadline', new Date(+expiry - 1000)), clock: () => calls++ ? +expiry : +expiry - 1000 };
  await assert.rejects(trading.purchase(buying, later.id, 1), code('offer-unavailable'));
  assert.equal((await read(buyer)).balance, 50000);
  assert.equal((await trading.Offer.findById(later.id)).terms.remaining, 1);
  assert.equal(await Operation.exists({ _id: buying.id }), null);
});

testing('a revoked zone cannot grant target effects and the next hunt uses the unlocked fallback', async () => {
  const id = await player({ level: 12 }, { zone: '09', targets: { '09': 'thunderlion' },
    pity: { L: 500, M: 20, DV: 20 }, discoveries: Object.fromEntries(activeForZoneFixture()) });
  await assert.rejects(hunting.selectTarget(action(id), 'thunderlion'), code('target-zone'));
  const result = await hunting.hunt(action(id));
  assert.equal(result.caught.length, 1);
  assert.equal((await read(id)).zooV2.zone, '01');
  assert.equal((await read(id)).zooV2.pity.DV, 21);
});

function activeForZoneFixture() {
  return catalog.active.slice(0, 60).map(animal => [animal.id, { at: null, source: 'test' }]);
}

testing('authorization on an active Zoo database grants a new account once and preserves existing and restricted accounts', async () => {
  const { acceptRules, RULES_VERSION, isAuthorized } = require('../utils/authorization');
  const previous = process.env.ZOO_V2_ENABLED;
  process.env.ZOO_V2_ENABLED = '1';
  try {
    const newcomer = await player({ rulesAcceptedVersion: 0, balance: 0, starterGrantPending: true });
    const existing = await player({ rulesAcceptedVersion: 0, balance: 876, starterGrantPending: false, lang: 'mm' });
    const restricted = await player({ rulesAcceptedVersion: 0, starterGrantPending: true, isBanned: true });
    assert.equal(isAuthorized(await read(newcomer)), false);
    const attempts = await Promise.all([acceptRules(newcomer), acceptRules(newcomer)]);
    assert.deepEqual(attempts.sort(), ['already', 'granted']);
    assert.equal((await read(newcomer)).balance, 50000);
    assert.equal((await read(newcomer)).rulesAcceptedVersion, RULES_VERSION);
    assert.equal(await acceptRules(existing), 'accepted');
    assert.equal((await read(existing)).balance, 876);
    assert.equal((await read(existing)).lang, 'mm');
    assert.equal(await acceptRules(restricted), 'unavailable');
    assert.equal((await read(restricted)).balance, 50000);
    assert.equal(isAuthorized(await read(restricted)), false);
  } finally {
    if (previous === undefined) delete process.env.ZOO_V2_ENABLED;
    else process.env.ZOO_V2_ENABLED = previous;
  }
});

testing('the gated ranked worker pairs live tickets and cannot settle a ticket that expires mid-transaction', async () => {
  const ranked = require('../utils/zoo/ranked');
  const rankedState = { owned: { ant: 1, tiger: 1, snail: 1 }, team: ['ant','tiger','snail'] };
  const a = await player({}, rankedState);
  const b = await player({}, rankedState);
  const policy = { seasonStart: +at - 86400000, maxRankGap: 1, maxIndividualGap: 0.15 };
  await ranked.participate(action(a), 'join', policy);
  await ranked.participate(action(b), 'join', policy);
  const late = new Date(+at + 89000);
  let calls = 0;
  const stale = { ...action(a, 'ranked-expiry', late), clock: () => calls++ ? +at + 90000 : +late };
  await assert.rejects(ranked.participate(stale, 'match', policy, b), code('ranked-queue-expired'));
  assert.equal(await Operation.exists({ _id: stale.id }), null);
  assert.equal(await ranked.processQueue(policy, at, () => +at), 1);
  assert.equal(await ranked.processQueue(policy, at, () => +at), 0);
  assert.equal(await battle.BattleRecord.countDocuments({ mode: 'ranked', players: { $all: [a, b] } }), 1);
});

testing('card game receipts fence both participants and settle exactly once across replay and uncertain commit', async () => {
  const { settleCard, initCardSettlements, collectionName } = require('../utils/cardSettlement');
  const db = mongoose.connection.db;
  const originalCore = process.env.ZOO_V2_ENABLED;
  const originalId = process.env.ZOO_CUTOVER_ID;
  process.env.ZOO_V2_ENABLED = '1';
  process.env.ZOO_CUTOVER_ID = (await cutover.control(db)).id;
  try {
    await initCardSettlements(db);
    const a = await player({ balance: 1000 }), b = await player({ balance: 1000 });
    for (const kind of ['bj', 'skm']) {
      const solo = { id: randomUUID(), kind, actor: a, mode: 'solo', bet: 100, net: 50 };
      const before = (await read(a)).balance;
      assert.deepEqual(await Promise.all([settleCard(User, solo), settleCard(User, solo)]), [true, true]);
      assert.equal((await read(a)).balance, before + 50);
      await assert.rejects(settleCard(User, { ...solo, net: 100 }), { code: 'card-operation-conflict' });
      const pvp = { id: randomUUID(), kind, actor: a, mode: 'pvp', bet: 100, winnerId: a, loserId: b };
      const beforeA = (await read(a)).balance, beforeB = (await read(b)).balance;
      const uncertain = { db: { db, transaction: async (fn, opts) => {
        await User.db.transaction(fn, opts);
        throw Object.assign(new Error('simulated lost commit response'), { code: 91 });
      } }, findOne: User.findOne.bind(User), updateOne: User.updateOne.bind(User) };
      assert.equal(await settleCard(uncertain, pvp), true);
      assert.equal(await settleCard(User, pvp), true);
      assert.equal((await read(a)).balance, beforeA + 100);
      assert.equal((await read(b)).balance, beforeB - 100);
      assert.equal(await db.collection(collectionName).countDocuments({ _id: 'card:' + pvp.id }), 1);
      const draw = { id: randomUUID(), kind, actor: a, mode: 'draw', bet: 100, opponent: b };
      assert.equal(await settleCard(User, draw), true);
      assert.equal(await settleCard(User, draw), true);
      await assert.rejects(settleCard(User, { ...draw, mode: 'pvp', winnerId: a, loserId: b }), { code: 'card-operation-conflict' });
      const rejected = { id: randomUUID(), kind, actor: a, mode: 'pvp', bet: 100000, winnerId: a, loserId: b };
      assert.equal(await settleCard(User, rejected), false);
      assert.equal((await read(a)).balance, beforeA + 100);
      assert.equal((await read(b)).balance, beforeB - 100);
      await cutover.pause(db, process.env.ZOO_CUTOVER_ID);
      try {
        assert.equal(await settleCard(User, pvp), true); // committed receipt, no new write
        const paused = { ...solo, id: randomUUID() };
        await assert.rejects(settleCard(User, paused), { code: 'zoo-writes-paused' });
        assert.equal(await db.collection(collectionName).countDocuments({ _id: 'card:' + paused.id }), 0);
        assert.equal((await read(a)).balance, beforeA + 100);
      } finally { await cutover.activate(db, await cutover.checkpoint(db)); }
    }
  } finally {
    if (originalCore === undefined) delete process.env.ZOO_V2_ENABLED; else process.env.ZOO_V2_ENABLED = originalCore;
    if (originalId === undefined) delete process.env.ZOO_CUTOVER_ID; else process.env.ZOO_CUTOVER_ID = originalId;
  }
});

testing('card settlement aborts both balance writes on failure and fences an in-flight pause', async () => {
  const { settleCard, initCardSettlements, collectionName } = require('../utils/cardSettlement');
  const db = mongoose.connection.db;
  const oldCore = process.env.ZOO_V2_ENABLED, oldId = process.env.ZOO_CUTOVER_ID;
  process.env.ZOO_V2_ENABLED = '1';
  process.env.ZOO_CUTOVER_ID = (await cutover.control(db)).id;
  try {
    await initCardSettlements(db);
    const a = await player({ balance: 1000 }), b = await player({ balance: 1000 });
    const request = { id: randomUUID(), actor: a, kind: 'bj', mode: 'pvp', bet: 100, winnerId: a, loserId: b };
    let writes = 0;
    const aborting = { db: User.db, findOne: User.findOne.bind(User),
      updateOne: async (...args) => { if (++writes === 2) throw Error('synthetic credit failure'); return User.updateOne(...args); } };
    await assert.rejects(settleCard(aborting, request), /synthetic credit failure/);
    assert.equal((await read(a)).balance, 1000);
    assert.equal((await read(b)).balance, 1000);
    assert.equal(await db.collection(collectionName).countDocuments({ _id: 'card:' + request.id }), 0);

    let enter, release;
    const entered = new Promise(resolve => { enter = resolve; });
    const proceed = new Promise(resolve => { release = resolve; });
    const racing = { db: User.db, findOne: User.findOne.bind(User),
      updateOne: async (...args) => { enter(); await proceed; return User.updateOne(...args); } };
    const settlement = settleCard(racing, request);
    await entered;
    const pause = cutover.pause(db, process.env.ZOO_CUTOVER_ID);
    release();
    const [outcome, paused] = await Promise.allSettled([settlement, pause]);
    assert.equal(paused.status, 'fulfilled');
    try {
      const receipt = await db.collection(collectionName).findOne({ _id: 'card:' + request.id });
      assert.equal((await read(a)).balance, receipt ? 1100 : 1000);
      assert.equal((await read(b)).balance, receipt ? 900 : 1000);
      if (receipt) {
        assert.equal(outcome.status, 'fulfilled');
        assert.equal(await settleCard(User, request), true);
      } else assert.equal(outcome.status, 'rejected');
      const snapshot = await cutover.checkpoint(db);
      assert.ok(snapshot.collections[collectionName]);
      await assert.rejects(settleCard(User, { ...request, id: randomUUID() }), { code: 'zoo-writes-paused' });
      assert.deepEqual(await cutover.checkpoint(db), snapshot);
    } finally { await cutover.activate(db, await cutover.checkpoint(db)); }
  } finally {
    if (oldCore === undefined) delete process.env.ZOO_V2_ENABLED; else process.env.ZOO_V2_ENABLED = oldCore;
    if (oldId === undefined) delete process.env.ZOO_CUTOVER_ID; else process.env.ZOO_CUTOVER_ID = oldId;
  }
});

testing('settlement receipt survives a fresh process and interoperates with User economy, gear, rings, crates, profiles and Quiz', async () => {
  const { settleCard, initCardSettlements, collectionName } = require('../utils/cardSettlement');
  const { getOrCreateProfile } = require('../models/Profile');
  const { isAuthorized } = require('../utils/authorization');
  const quiz = require('../utils/quizStore');
  const { promisify } = require('node:util');
  const run = promisify(require('node:child_process').execFile);
  const oldCore = process.env.ZOO_V2_ENABLED, oldId = process.env.ZOO_CUTOVER_ID;
  const db = mongoose.connection.db;
  process.env.ZOO_V2_ENABLED = '1';
  process.env.ZOO_CUTOVER_ID = (await cutover.control(db)).id;
  try {
    await initCardSettlements(db);
    const id = await player({ balance: 50000, boxes: 2 }, { owned: { ant: 2 }, claimed: ['milestone-10'] });
    const stale = await User.findOne({ userId: id });
    const request = { id: randomUUID(), kind: 'skm', actor: id, mode: 'solo', bet: 100, net: 100 };
    assert.equal(await settleCard(User, request), true);
    const program = `const mongoose = require('mongoose');
      const { User } = require('./models/User');
      const { settleCard } = require('./utils/cardSettlement');
      (async () => { await mongoose.connect(process.env.CARD_TEST_URI, { dbName: process.env.CARD_TEST_DB });
      try { if (!await settleCard(User, JSON.parse(process.env.CARD_TEST_REQUEST))) process.exitCode = 1; }
      finally { await mongoose.disconnect(); } })().catch(error => { console.error(error.code || error.name); process.exitCode = 1; });`;
    await run(process.execPath, ['-e', program], { env: { ...process.env, CARD_TEST_URI: uri,
      CARD_TEST_DB: database, CARD_TEST_REQUEST: JSON.stringify(request) } });
    assert.equal((await read(id)).balance, 50100);
    assert.equal(await db.collection(collectionName).countDocuments({ _id: 'card:' + request.id }), 1);
    stale.balance += 20;
    await assert.rejects(stale.save(), error => error.name === 'DocumentNotFoundError');
    await hunting.buyEquipment(action(id), '011');
    await hunting.equipItem(action(id), '011');
    const fresh = await User.findOne({ userId: id });
    const buy = require('../commands/economy/shop').find(c => c.names.includes('buy'));
    await buy.execute({ reply: async value => value }, ['041', '1'], fresh);
    assert.equal((await read(id)).balance, 40000);
    assert.equal((await read(id)).rings.ring1, 1);
    assert.equal((await read(id)).zooV2.equipped.clover.code, '011');
    const crate = action(id);
    const opened = await hunting.openCrates(crate, 1);
    assert.deepEqual(await hunting.openCrates(crate, 1), opened);
    assert.equal((await read(id)).boxes, 1 + (opened.levelUpText ? 1 : 0));
    const profile = await getOrCreateProfile(id, 'Card fixture');
    assert.equal(profile.userId, id);
    assert.ok(isAuthorized(await read(id)));
    const beforeQuiz = (await read(id)).balance;
    await quiz.init();
    const quizId = randomUUID();
    assert.equal(await quiz.answer(quizId, id, true, 100), 100);
    assert.equal(await quiz.answer(quizId, id, true, 100), null);
    const final = await read(id);
    assert.equal(final.balance, beforeQuiz + 100);
    assert.equal(final.rings.ring1, 1);
    assert.deepEqual(final.zooV2.claimed, ['milestone-10']);
    assert.ok(final.zooV2.owned.ant >= 2);
    const wallet = require('../commands/economy/wallet').find(c => c.names.includes('bal'));
    const payload = await wallet.execute({ author: { username: 'Fixture', displayAvatarURL: () => 'https://example.test/avatar.png' },
      reply: async value => value }, [], final);
    assert.ok(payload.embeds[0].toJSON().description.includes(final.balance.toLocaleString()));
  } finally {
    if (oldCore === undefined) delete process.env.ZOO_V2_ENABLED; else process.env.ZOO_V2_ENABLED = oldCore;
    if (oldId === undefined) delete process.env.ZOO_CUTOVER_ID; else process.env.ZOO_CUTOVER_ID = oldId;
  }
});

testing('legacy card receipts are durable before Zoo preparation and block new writes afterwards', async () => {
  const { settleCard, initCardSettlements } = require('../utils/cardSettlement');
  const old = process.env.ZOO_V2_ENABLED;
  delete process.env.ZOO_V2_ENABLED;
  const name = 'zoo_v2_test_card_' + randomUUID().replaceAll('-', '');
  const conn = await mongoose.createConnection(uri, { dbName: name, serverSelectionTimeoutMS: 6000 }).asPromise();
  try {
    const LegacyUser = conn.model('LegacyCardUser', User.schema, 'users');
    await LegacyUser.init();
    await initCardSettlements(conn.db);
    const actor = 'legacy-card-fixture';
    await conn.db.collection('users').insertOne({ userId: actor, balance: 1000, rulesAcceptedVersion: 1 });
    const request = { id: randomUUID(), kind: 'bj', actor, mode: 'solo', bet: 100, net: 50 };
    assert.equal(await settleCard(LegacyUser, request), true);
    assert.equal(await settleCard(LegacyUser, request), true);
    assert.equal((await LegacyUser.findOne({ userId: actor })).balance, 1050);
    await cutover.prepare(conn.db);
    assert.equal(await settleCard(LegacyUser, request), true);
    await assert.rejects(settleCard(LegacyUser, { ...request, id: randomUUID() }), { code: 'zoo-legacy-rollback-blocked' });
    assert.equal((await LegacyUser.findOne({ userId: actor })).balance, 1050);
  } finally {
    await conn.dropDatabase();
    await conn.close();
    if (old !== undefined) process.env.ZOO_V2_ENABLED = old;
  }
});
