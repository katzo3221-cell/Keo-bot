'use strict';

const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { join } = require('node:path');
const mongoose = require('mongoose');
const { User } = require('../models/User');
const { newState } = require('../utils/zoo/migration');
const { initZoo } = require('../utils/zoo/startup');
const cutover = require('../utils/zoo/cutover');
const trading = require('../utils/zoo/trading');
const { commerceEnvironment } = require('../scripts/test-support/zoo-commerce.cjs');
const unique = require('../utils/zoo/unique');
const { Operation } = require('../utils/zoo/store');
const { UniqueInstance } = require('../models/ZooUnique');
const { active } = require('../data/zoo/catalog');
const { getTodayMyanmarDate } = require('../utils/helpers');

const uri = process.env.ZOO_TEST_MONGO_URI;
const allowed = /^mongodb:\/\/(?:127\.0\.0\.1|localhost):27017\/zoo_v2_test\?replicaSet=rs0(?:&directConnection=true)?$/.test(uri ?? '');
if (uri && !allowed) throw new Error('Process tests require a disposable loopback replica set');
const dbName = `zoo_v2_races_${randomUUID().replaceAll('-', '')}`;
const workers = new Set();
const epoch = new Date('2026-12-14T05:00:00Z');
const action = (actor, at = epoch) => ({ actor, id: randomUUID(), at, clock: () => +at, entropy: 'process-race' });
const find = userId => User.findOne({ userId }).lean();
const checking = (name, fn) => test(name, { skip: !allowed, timeout: 45000 }, fn);
const fulfilled = rows => rows.filter(row => !row.error);
const rejected = rows => rows.filter(row => row.error).map(row => row.error);
let a;
let b;

async function worker() {
  const child = fork(join(__dirname, '..', 'scripts', 'test-support', 'zoo-worker.cjs'), [dbName],
    { env: { ...process.env, ZOO_V2_ENABLED: '1', ZOO_V2_TRADING: '1' }, serialization: 'advanced', stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  workers.add(child);
  const [ready] = await once(child, 'message');
  assert.equal(ready.phase, 'ready');
  return child;
}

function invoke(child, op, input, park) {
  const request = randomUUID();
  const payload = input.map(value => typeof value?.clock === 'function'
    ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'clock')) : value);
  let arrived;
  const parked = new Promise(resolve => { arrived = resolve; });
  const done = new Promise(resolve => {
    const receive = message => {
      if (message.request !== request) return;
      if (message.phase === 'parked') return arrived();
      child.off('message', receive);
      child.off('exit', exit);
      resolve(message);
    };
    const exit = () => {
      child.off('message', receive);
      resolve({ error: 'worker-exited' });
    };
    child.on('message', receive);
    child.once('exit', exit);
    child.send({ request, op, input: payload, park });
  });
  const resume = () => child.send({ request, op: 'continue' });
  return { parked, done, resume };
}

async function player(userId, zoo = {}, fields = {}) {
  const _id = new mongoose.Types.ObjectId('69000000' + new mongoose.Types.ObjectId().toHexString().slice(8));
  return User.create({ _id, userId, rulesAcceptedVersion: 1, level: 15, balance: 10000,
    lang: 'en', zooV2: { ...newState(true), ...zoo }, ...fields });
}

before(async () => {
  if (!allowed) return;
  await mongoose.connect(uri, { dbName, serverSelectionTimeoutMS: 5000 });
  assert.equal((await mongoose.connection.db.admin().command({ hello: 1 })).setName, 'rs0');
  await User.init();
  await require('../models/LuckEvent').init();
  await initZoo();
  const db = mongoose.connection.db;
  await cutover.prepare(db);
  await cutover.activate(db, await cutover.checkpoint(db));
  await unique.initializeSeason(new Date(+epoch - 86400000), new Date(+epoch + 90 * 86400000));
  [a,b] = await Promise.all([worker(),worker()]);
  assert.notEqual(a.pid,b.pid);
});

after(async () => {
  for (const child of workers) {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child,'exit');
      child.disconnect();
      await exit;
    }
  }
  if (allowed && mongoose.connection.name === dbName) {
    try { await mongoose.connection.dropDatabase(); } finally { await mongoose.disconnect(); }
  }
});

checking('independent processes cannot double-charge hunts, oversell inventory or double-claim collection rewards', async () => {
  const ids = Object.fromEntries(active.slice(0, 10).map(animal => [animal.id, { at: null, source: 'test' }]));
  await player('race-hunt', { owned: { lion:3 }, discoveries: ids, locks: { lion:1 } });
  const runs = await Promise.all([invoke(a,'hunt',[action('race-hunt')]).done, invoke(b,'hunt',[action('race-hunt')]).done]);
  assert.equal(fulfilled(runs).length, 1);
  assert.deepEqual(rejected(runs), ['hunt-cooldown']);
  const purchase = { id:'lion', count:2, confirmed:true };
  const sales = await Promise.all([invoke(a,'sell',[action('race-hunt'),purchase]).done,
    invoke(b,'sell',[action('race-hunt'),purchase]).done]);
  assert.equal(fulfilled(sales).length, 1);
  assert.deepEqual(rejected(sales), ['protected-quantity']);
  const claims = await Promise.all([invoke(a,'claim',[action('race-hunt'),'milestone-10']).done,
    invoke(b,'claim',[action('race-hunt'),'milestone-10']).done]);
  assert.equal(fulfilled(claims).length, 1);
  assert.deepEqual(rejected(claims), ['no-rewards']);
  const user = await find('race-hunt');
  assert.equal(user.balance, 14990);
  assert.equal(user.zooV2.owned.lion, 1);
  assert.equal(user.zooV2.totalHunts, 1);
  assert.equal(user.zooV2.totalAnimalRolls, 1);
  assert.equal(user.zooV2.claimed.length,1);
});

checking('independent processes settle direct trade and market inventory once and conserve taxed money', async t => {
  commerceEnvironment(t);
  await player('race-seller', { owned: { rabbit:2,ant:1 }, totalHunts:100 });
  await player('race-buyer', { totalHunts:100 });
  await player('race-buyer-2', { totalHunts:100 });
  const { id } = await trading.createTrade(action('race-seller'),'race-buyer',{animals:{rabbit:1}});
  await trading.tradeStep(action('race-buyer'),id,'offer',1,{coins:100});
  await trading.tradeStep(action('race-buyer'),id,'accept',2);
  await trading.tradeStep(action('race-seller'),id,'accept',2);
  const trade = await Promise.all([invoke(a,'tradeStep',[action('race-seller'),id,'confirm',2]).done,
    invoke(b,'tradeStep',[action('race-buyer'),id,'confirm',2]).done]);
  assert.equal(fulfilled(trade).length,2);
  assert.equal(trade.filter(row=>row.result.status==='settled').length,1);
  const market = await trading.makeListing(action('race-seller'),'market',{id:'ant',quantity:1},100);
  const fills = await Promise.all([invoke(a,'purchase',[action('race-buyer'),market.id,1]).done,
    invoke(b,'purchase',[action('race-buyer-2'),market.id,1]).done]);
  assert.equal(fulfilled(fills).length,1);
  const accounts = await Promise.all(['race-seller','race-buyer','race-buyer-2'].map(find));
  assert.equal(accounts.reduce((sum,user)=>sum+user.balance,0),29993);
  assert.equal(accounts.reduce((sum,user)=>sum+(user.zooV2.owned?.rabbit??0),0),2);
  assert.equal(accounts.reduce((sum,user)=>sum+(user.zooV2.owned?.ant??0),0),1);
  assert.equal(await trading.Offer.countDocuments({ _id:{$in:[id,market.id]},status:'settled' }),2);
});

checking('independent auctions keep only one winning deposit and refund competing bidders', async t => {
  commerceEnvironment(t);
  await player('auction-seller',{owned:{lion:1},totalHunts:100});
  await player('auction-bidder-a',{totalHunts:100});
  await player('auction-bidder-b',{totalHunts:100});
  const { id }=await trading.makeListing(action('auction-seller'),'auction',{id:'lion',quantity:1},100,1);
  const bids=await Promise.all([invoke(a,'bid',[action('auction-bidder-a'),id,100]).done,
    invoke(b,'bid',[action('auction-bidder-b'),id,120]).done]);
  assert.ok(bids.some(row=>row.result?.coins===120));
  const winnerBefore=await find('auction-bidder-b');
  assert.equal(winnerBefore.balance,9880);
  assert.equal((await find('auction-bidder-a')).balance,10000);
  const ended=new Date(+epoch+3600001);
  const finish=await Promise.all([trading.recoverExpired(ended,25,{clock:()=>+ended}),
    trading.recoverExpired(ended,25,{clock:()=>+ended})]);
  assert.ok(finish.some(row=>row.settled===1));
  assert.equal((await find('auction-bidder-b')).zooV2.owned.lion,1);
  assert.equal((await find('auction-seller')).balance,10110);
  assert.equal(await Operation.countDocuments({_id:`zoo-expiry:${id}`}),1);
});

checking('independent craft requests preserve one grant and the 1,000-shard debit',async()=>{
  await player('race-craft',{shards:2000,discoveries:Object.fromEntries(active.slice(0,60).map(animal=>[animal.id,{source:'test'}]))});
  const grants=await Promise.all([invoke(a,'craft',[action('race-craft')]).done,
    invoke(b,'craft',[action('race-craft')]).done]);
  assert.equal(fulfilled(grants).length,1);
  assert.deepEqual(rejected(grants),['already-crafted']);
  assert.equal(await UniqueInstance.countDocuments({owner:'race-craft'}),1);
  assert.equal((await find('race-craft')).zooV2.shards,1000);
});

checking('one account can settle a hunt, NPC sale, trade, bid and craft across competing processes', async t => {
  commerceEnvironment(t);
  const actor = 'mixed-race-player';
  const partner = 'mixed-race-partner';
  const seller = 'mixed-race-seller';
  const discoveries = Object.fromEntries(active.slice(0, 60).map(animal => [animal.id, { source: 'test' }]));
  await player(actor, { totalHunts: 100, owned: { ant: 5, rabbit: 2 }, shards: 1000, discoveries });
  await player(partner, { totalHunts: 100 });
  await player(seller, { totalHunts: 100, owned: { lion: 1 } });
  const trade = await trading.createTrade(action(actor), partner, { animals: { rabbit: 1 } });
  await trading.tradeStep(action(partner), trade.id, 'offer', 1, { coins: 100 });
  await trading.tradeStep(action(partner), trade.id, 'accept', 2);
  await trading.tradeStep(action(actor), trade.id, 'accept', 2);
  await trading.tradeStep(action(partner), trade.id, 'confirm', 2);
  const auction = await trading.makeListing(action(seller), 'auction', { id: 'lion', quantity: 1 }, 100, 1);

  const [hunt, sale, confirmation, bid, craft] = await Promise.all([
    invoke(a, 'hunt', [action(actor)]).done,
    invoke(b, 'sell', [action(actor), { id: 'ant', count: 2, confirmed: true }]).done,
    invoke(b, 'tradeStep', [action(actor), trade.id, 'confirm', 2]).done,
    invoke(a, 'bid', [action(actor), auction.id, 150]).done,
    invoke(b, 'craft', [action(actor)]).done,
  ]);
  assert.deepEqual(rejected([hunt, sale, confirmation, bid, craft]), []);
  assert.equal(confirmation.result.status, 'settled');
  const [account, counterparty, auctioneer] = await Promise.all([actor, partner, seller].map(find));
  const held = await trading.Offer.findById(auction.id).lean();
  assert.equal(account.balance, 9948);
  assert.equal(counterparty.balance, 9900);
  assert.equal(auctioneer.balance, 10000);
  assert.deepEqual(held.terms.bid, { bidder: actor, coins: 150 });
  assert.equal(account.balance + counterparty.balance + auctioneer.balance + held.terms.bid.coins, 29998);
  assert.equal(counterparty.zooV2.owned.rabbit, 1);
  assert.equal(account.zooV2.totalHunts, 101);
  assert.equal(Object.values(account.zooV2.owned).reduce((sum, quantity) => sum + quantity, 0), 5);
  assert.equal(account.zooV2.shards, 0);
  assert.equal(await UniqueInstance.countDocuments({ owner: actor }), 1);
});

checking('cross-process legacy wallet and quest writes preserve Zoo charges and quest idempotency',async()=>{
  const today=getTodayMyanmarDate();
  await player('race-legacy',{}, {level:1,dailyQuestDate:today,dailyQuests:{hunt:10,battleWin:0,work:0,claimed:[]}});
  const at=new Date();
  const activities=await Promise.all([invoke(a,'walletDaily',[action('race-legacy',at)]).done,
    invoke(b,'hunt',[action('race-legacy',at)]).done]);
  assert.equal(fulfilled(activities).length,2);
  // A hunt that settles first adds 10 EXP and raises the daily payout by 5 coins.
  const dailyReward=Number(/\*\*(500|505) coins\*\*/.exec(activities[0].result)?.[1]);
  assert.ok(Number.isSafeInteger(dailyReward));
  const balanceAfterDailyAndHunt=10000+dailyReward-10;
  const afterHunt=await find('race-legacy');
  assert.equal(afterHunt.balance,balanceAfterDailyAndHunt);
  assert.equal(afterHunt.zooV2.totalHunts,1);
  assert.equal(afterHunt.exp,110);
  const first=invoke(a,'quest',[action('race-legacy',at)]);
  const second=invoke(b,'quest',[action('race-legacy',at)]);
  await Promise.all([first.parked,second.parked]);
  first.resume();
  second.resume();
  const settled=await Promise.all([first.done,second.done]);
  assert.equal(fulfilled(settled).length,1);
  assert.deepEqual(rejected(settled),['DocumentNotFoundError']);
  const user=await find('race-legacy');
  assert.deepEqual(user.dailyQuests.claimed,['hunt']);
  assert.equal(user.balance,balanceAfterDailyAndHunt+11500); // 1,500 quest + 10,000 profile Level 2 reward
  assert.equal(user.boxes,4);      // daily 2, quest 1, profile Level 2 reward 1
});

checking('SIGKILL before commit leaves no debit, and SIGKILL after commit replays without a second charge',async()=>{
  const admin=mongoose.connection.db.admin();
  const original=await admin.command({getParameter:1,transactionLifetimeLimitSeconds:1});
  await admin.command({setParameter:1,transactionLifetimeLimitSeconds:5});
  try {
    await player('race-crash');
    const debit=action('race-crash');
    let crash=await worker();
    const pre=invoke(crash,'debit',[debit],'before');
    await pre.parked;
    const killedBefore=once(crash,'exit');
    crash.kill('SIGKILL');
    assert.equal((await killedBefore)[1],'SIGKILL');
    assert.equal((await find('race-crash')).balance,10000);
    assert.equal(await Operation.exists({_id:debit.id}),null);
    const retry=await invoke(a,'debit',[debit]).done;
    assert.equal(retry.result.balance,9679);
    assert.equal(await Operation.countDocuments({_id:debit.id}),1);

    crash=await worker();
    const hunt=action('race-crash');
    const post=invoke(crash,'hunt',[hunt],'after');
    await post.parked;
    const killedAfter=once(crash,'exit');
    crash.kill('SIGKILL');
    assert.equal((await killedAfter)[1],'SIGKILL');
    const committed=await Operation.findById(hunt.id).lean();
    assert.ok(committed);
    const replay=await invoke(b,'hunt',[hunt]).done;
    assert.deepEqual(replay.result,committed.result);
    const account=await find('race-crash');
    assert.equal(account.balance,9669);
    assert.equal(account.zooV2.totalHunts,1);
    assert.equal(await Operation.countDocuments({_id:hunt.id}),1);
  } finally {
    await admin.command({setParameter:1,transactionLifetimeLimitSeconds:original.transactionLifetimeLimitSeconds});
  }
});

checking('a restarted process recovers auction escrow after the bidder process dies after commit', async t => {
  commerceEnvironment(t);
  await player('auction-crash-seller', { owned: { lion: 1 }, totalHunts: 100 });
  await player('auction-crash-buyer', { totalHunts: 100 });
  const offer = await trading.makeListing(action('auction-crash-seller'), 'auction', { id: 'lion', quantity: 1 }, 100, 1);
  const bid = action('auction-crash-buyer');
  const child = await worker();
  const inflight = invoke(child, 'bid', [bid, offer.id, 100], 'after');
  await inflight.parked;
  const exit = once(child, 'exit');
  child.kill('SIGKILL');
  assert.equal((await exit)[1], 'SIGKILL');
  assert.equal((await find('auction-crash-buyer')).balance, 9900);
  assert.equal((await trading.Offer.findById(offer.id)).terms.bid.coins, 100);
  const resumed = await worker();
  const expiry = new Date(+epoch + 3600001);
  const close = action('auction-crash-seller', expiry);
  close.id = `zoo-expiry:${offer.id}`;
  const done = await Promise.all([invoke(resumed, 'close', [close, 'auction', offer.id, true]).done,
    invoke(b, 'close', [close, 'auction', offer.id, true]).done]);
  assert.deepEqual(done.map(item => item.result.status), ['settled', 'settled']);
  assert.equal(await Operation.countDocuments({ _id: close.id }), 1);
  assert.equal((await find('auction-crash-seller')).balance, 10092);
  assert.equal((await find('auction-crash-buyer')).zooV2.owned.lion, 1);
});


checking('actual bot shutdown waits past 15 seconds for a claimed uncertain card commit and preserves replay', async () => {
  const { settleCard, initCardSettlements, collectionName } = require('../utils/cardSettlement');
  const db = mongoose.connection.db;
  await initCardSettlements(db);
  const actor = 'shutdown-card-fixture';
  await player(actor);
  const marker = await cutover.control(db);
  const request = { id: randomUUID(), actor, kind: 'bj', mode: 'solo', bet: 100, net: 50 };
  const child = fork(join(__dirname, '..', 'index.js'), [], {
    env: { ...process.env, PORT: '0', DISCORD_TOKEN: 'isolated-card-shutdown',
      MONGO_URI: uri, CARD_SHUTDOWN_DB: dbName, CARD_SHUTDOWN_REQUEST: JSON.stringify(request),
      ZOO_V2_ENABLED: '1', ZOO_CUTOVER_ID: marker.id, ZOO_V2_FINAL: '0', ZOO_V2_RANKED: '0',
      ZOO_V2_BOSS: '0', ZOO_V2_TOURNAMENT: '0', ZOO_V2_TRADING: '0' },
    execArgv: ['--require', join(__dirname, '..', 'scripts', 'test-support', 'card-shutdown.cjs')],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const exited = once(child, 'exit');
  try {
    const [ready] = await once(child, 'message');
    assert.equal(ready.phase, 'committed');
    assert.equal((await find(actor)).balance, 10050);
    child.kill('SIGTERM');
    await new Promise(resolve => setTimeout(resolve, 16000));
    assert.equal(child.exitCode, null, 'driver must remain open after the general drain deadline');
    assert.equal(child.signalCode, null);
    const outcome = once(child, 'message');
    child.send({ type: 'resolve-commit' });
    assert.deepEqual((await outcome)[0], { phase: 'settled', result: true, lockHeld: true, connected: true });
    assert.deepEqual(await exited, [0, null]);
    const receipt = await db.collection(collectionName).findOne({ _id: 'card:' + request.id });
    assert.equal(receipt.settled, true);
    assert.equal((await find(actor)).balance, 10050);
    // Reopen/replay from a different process context, after the original exits.
    assert.equal(await settleCard(User, request), true);
    assert.equal((await find(actor)).balance, 10050);
    assert.equal(await db.collection(collectionName).countDocuments({ _id: 'card:' + request.id }), 1);
  } finally {
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; }
  }
});
