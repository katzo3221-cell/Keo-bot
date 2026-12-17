'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');
const mongoose = require('mongoose');

const cutover = require('../utils/zoo/cutover');
const { User } = require('../models/User');
const { active } = require('../data/zoo/catalog');
const v1Ids = new Set(require('../data/animals').map(animal => animal.id));
const { initZoo } = require('../utils/zoo/startup');
const hunting = require('../utils/zoo/hunting');
const trading = require('../utils/zoo/trading');
const { commerceEnvironment } = require('../scripts/test-support/zoo-commerce.cjs');
const unique = require('../utils/zoo/unique');

const uri = process.env.ZOO_TEST_MONGO_URI;
const allowed = /^mongodb:\/\/(?:127\.0\.0\.1|localhost):27017\/zoo_v2_test\?replicaSet=rs0(?:&directConnection=true)?$/.test(uri ?? '');
if (uri && !allowed) throw new Error('Rollback tests require a disposable loopback replica set');
const run = promisify(execFile);

async function copyDatabase(source, target) {
  if (process.env.ZOO_TEST_ROLLBACK_CONTAINER === 'keo-zoo-remediation-mongo') {
    const archive = `/tmp/${source.databaseName}-${target.databaseName}.archive`;
    const docker = (...args) => run('docker', ['exec', process.env.ZOO_TEST_ROLLBACK_CONTAINER, ...args]);
    try {
      await docker('mongodump', '--archive=' + archive, '--db', source.databaseName);
      await docker('mongorestore', '--archive=' + archive, '--nsFrom', source.databaseName + '.*',
        '--nsTo', target.databaseName + '.*', '--stopOnError');
    } finally {
      await docker('rm', '-f', archive);
    }
    return;
  }
  for (const info of await source.listCollections().toArray()) {
    await target.createCollection(info.name, info.options);
    const from = source.collection(info.name);
    const to = target.collection(info.name);
    for await (const document of from.find({}, { promoteValues: false })) await to.insertOne(document);
    for (const { key, name, v: _version, ns: _namespace, ...options } of await from.indexes()) {
      if (name !== '_id_') await to.createIndex(key, { ...options, name });
    }
  }
}

test('compatible rollback preserves post-cutover ledger, animals, held coins, escrow and Unique ownership', {
  skip: !allowed, timeout: 45000,
}, async t => {
  commerceEnvironment(t);
  const name = 'zoo_v2_rollback_' + randomUUID().replaceAll('-', '');
  const sourceName = name + '_source';
  const restoredName = name + '_restore';
  const oldName = name + '_old';
  const client = await new mongoose.mongo.MongoClient(uri).connect();
  const evidence = await mkdtemp(join(tmpdir(), 'keo-zoo-test-rollback-'));
  const source = client.db(sourceName);
  const old = client.db(oldName);
  const restored = client.db(restoredName);
  const at = new Date('2026-12-14T05:00:00Z');
  const action = actor => ({ actor, id: randomUUID(), at, clock: () => +at, entropy: 'rollback-fixture' });
  try {
    await mongoose.connect(uri, { dbName: sourceName });
    await User.init();
    await require('../models/LuckEvent').init();
    await initZoo();
    const users = source.collection('users');
    const v1 = {
      userId: 'rollback-a', _id: new mongoose.Types.ObjectId('690000000000000000000001'), rulesAcceptedVersion: 1,
      username: 'Rollback Fixture', balance: 10000, level: 15, exp: 20, battleLevel: 3, battleExp: 42,
      lang: 'mm', zoo: { 'ပုရွက်ဆိတ် (Common)': '6', 'ယုန်ဖြူလေး (Uncommon)': 4, 'ခြင်္သေ့မင်း (Legendary)': 1 },
      collectedAnimals: active.filter(animal=>v1Ids.has(animal.id)).slice(0,60).map(animal=>animal.id),
      items: ['bow2', 'sword1'], itemUses: { bow2:'6', sword1:'26' }, storedItems: { sword1: 3 },
    };
    await users.insertMany([v1,{ userId:'rollback-b', _id:new mongoose.Types.ObjectId('690000000000000000000002'),
      balance:10000,level:15,lang:'en',rulesAcceptedVersion:1 }]);
    const migrationEnv = { ...process.env, ZOO_MIGRATION_URI: uri, ZOO_MIGRATION_DB: sourceName };
    const migration = ['scripts/zoo-migrate.js'];
    assert.match((await run(process.execPath,migration,{env:migrationEnv})).stderr,/written 0/);
    await assert.rejects(run(process.execPath,[...migration,'--apply'],{env:migrationEnv}),/zoo-pause-required/);
    const marker=await cutover.prepare(source);
    assert.match((await run(process.execPath,[...migration,'--apply'],{env:migrationEnv})).stderr,/written 2/);
    assert.match((await run(process.execPath,[...migration,'--apply'],{env:migrationEnv})).stderr,/written 0/);
    const migrated=await users.findOne({userId:'rollback-a'});
    assert.equal(migrated.balance,v1.balance);
    assert.equal(migrated.exp,v1.exp);
    assert.equal(migrated.battleExp,v1.battleExp);
    assert.equal(migrated.zooV2.owned.ant,6);
    assert.equal(migrated.zooV2.equipped.clover.durability,6);
    assert.equal(migrated.zooV2.legacyEquipment.sword1.equipped.durability.remaining,26);
    assert.equal(migrated.zooV2.legacyEquipment.sword1.stored.quantity,3);

    const preCutover=await cutover.checkpoint(source);
    await copyDatabase(source,old);
    await cutover.activate(source,preCutover);
    await cutover.assertStartup(source,true,marker.id);
    await assert.rejects(cutover.assertStartup(source,false),/zoo-legacy-rollback-blocked/);

    // Synthetic eligibility avoids 100 live hunt commands. Real settlements below
    // use the normal production transaction entry points.
    await users.updateMany({},{$set:{'zooV2.totalHunts':100}});
    await users.updateOne({userId:'rollback-a'},{$set:{'zooV2.shards':2000}});
    await unique.initializeSeason(new Date(+at-86400000),new Date(+at+90*86400000));
    const huntAction=action('rollback-a');
    const hunt=await hunting.hunt(huntAction);
    assert.equal(hunt.caught.length,1);
    await hunting.claimCollection(action('rollback-a'),'milestone-10');
    await hunting.sell(action('rollback-a'),{id:'ant',count:1});
    const market=await trading.makeListing(action('rollback-a'),'market',{id:'rabbit',quantity:2},100);
    const auction=await trading.makeListing(action('rollback-a'),'auction',{id:'lion',quantity:1},100,1);
    await trading.bid(action('rollback-b'),auction.id,100);
    const direct=await trading.createTrade(action('rollback-a'),'rollback-b',{animals:{rabbit:1}});
    await trading.tradeStep(action('rollback-b'),direct.id,'offer',1,{coins:30});
    for (const actor of ['rollback-a','rollback-b']) await trading.tradeStep(action(actor),direct.id,'accept',2);
    for (const actor of ['rollback-a','rollback-b']) await trading.tradeStep(action(actor),direct.id,'confirm',2);
    const serial=await unique.craft(action('rollback-a'));
    const serialListing=await trading.makeListing(action('rollback-a'),'market',{serial:serial.id,quantity:1},150);

    const { settleCard, initCardSettlements, collectionName } = require('../utils/cardSettlement');
    const priorEnabled = process.env.ZOO_V2_ENABLED, priorCutover = process.env.ZOO_CUTOVER_ID;
    process.env.ZOO_V2_ENABLED = '1';
    process.env.ZOO_CUTOVER_ID = marker.id;
    t.after(() => {
      if (priorEnabled === undefined) delete process.env.ZOO_V2_ENABLED; else process.env.ZOO_V2_ENABLED = priorEnabled;
      if (priorCutover === undefined) delete process.env.ZOO_CUTOVER_ID; else process.env.ZOO_CUTOVER_ID = priorCutover;
    });
    await initCardSettlements(source);
    const card = { id: randomUUID(), actor: 'rollback-a', kind: 'bj', mode: 'solo', bet: 100, net: 50 };
    const rejected = { id: randomUUID(), actor: 'rollback-a', kind: 'skm', mode: 'pvp', bet: 100000, winnerId: 'rollback-a', loserId: 'rollback-b' };
    const draw = { id: randomUUID(), actor: 'rollback-a', kind: 'bj', mode: 'draw', bet: 100, opponent: 'rollback-b' };
    assert.equal(await settleCard(User, card), true);
    assert.equal(await settleCard(User, rejected), false);
    assert.equal(await settleCard(User, draw), true);
    const cardRows = await source.collection(collectionName).find().sort({ _id: 1 }).toArray();
    assert.equal(cardRows.length, 3);

    await cutover.pause(source,marker.id);
    await assert.rejects(hunting.hunt(action('rollback-a')),/zoo-writes-paused/);
    const checkpoint=await cutover.checkpoint(source);
    await assert.rejects(cutover.verifyRestore(source,old,preCutover),/zoo-checkpoint-mismatch/);
    await assert.rejects(cutover.verifyRestore(source,old,checkpoint),/zoo-checkpoint-mismatch/);
    await assert.rejects(cutover.activate(old,preCutover),/zoo-authoritative-source-required/);
    await copyDatabase(source,restored);
    const proof=await cutover.verifyRestore(source,restored,checkpoint);
    assert.deepEqual(proof.collections,checkpoint.collections);
    assert.equal(proof.collections.animal_escrows.count,4);
    assert.equal(proof.collections.unique_instances.count,1);
    assert.equal(proof.collections[collectionName].count, 3);
    assert.deepEqual(await restored.collection(collectionName).find().sort({ _id: 1 }).toArray(), cardRows);
    // Removing a single receipt must invalidate the restore proof, even if
    // both users' balances are correct.
    const removed = cardRows[0];
    await restored.collection(collectionName).deleteOne({ _id: removed._id });
    await assert.rejects(cutover.verifyRestore(source, restored, checkpoint), /zoo-checkpoint-mismatch/);
    await restored.collection(collectionName).insertOne(removed);

    const roster=await restored.collection('users').find().sort({userId:1}).toArray();
    const [seller,buyer]=roster;
    assert.equal(seller.balance,11074);
    assert.equal(buyer.balance,9870);
    assert.equal(seller.zooV2.totalHunts,101);
    assert.equal(seller.zooV2.equipped.clover.durability,5);
    assert.equal(seller.zooV2.shards,1000);
    assert.equal(buyer.zooV2.owned.rabbit,1);
    assert.equal(seller.zooV2.owned.rabbit,1+Number(hunt.caught[0]==='rabbit'));
    assert.equal(seller.zooV2.owned.ant,5+Number(hunt.caught[0]==='ant'));
    assert.deepEqual(seller.zooV2.claimed,['milestone-10']);
    assert.deepEqual(seller.zooV2.legacyEquipment,migrated.zooV2.legacyEquipment);
    assert.equal((await restored.collection('animal_escrows').findOne({_id:market.id})).terms.remaining,2);
    assert.equal((await restored.collection('animal_escrows').findOne({_id:auction.id})).terms.bid.coins,100);
    assert.equal((await restored.collection('animal_escrows').findOne({_id:direct.id})).status,'settled');
    const instance=await restored.collection('unique_instances').findOne({_id:serial.id});
    assert.equal(instance.owner,'rollback-a');
    assert.equal(instance.escrow,serialListing.id);
    assert.equal(await restored.collection('unique_ownership_history').countDocuments({instanceId:serial.id}),1);

    await restored.collection('users').updateOne({userId:'rollback-a'},{$inc:{balance:1}});
    await assert.rejects(cutover.activateRestored(source,restored,checkpoint),/zoo-checkpoint-mismatch/);
    assert.equal((await cutover.control(source)).phase,'paused');
    await restored.collection('users').updateOne({userId:'rollback-a'},{$inc:{balance:-1}});
    const cutoverCli = ['scripts/zoo-cutover.js'];
    const manifestPath = join(evidence, 'checkpoint.json');
    const cliEnv = { ...process.env, ZOO_ADMIN_URI: uri, ZOO_ADMIN_DB: sourceName, ZOO_SOURCE_DB: sourceName };
    const runCutover = (command, database) => run(process.execPath, [...cutoverCli, command, manifestPath],
      { env: { ...cliEnv, ZOO_ADMIN_DB: database } });
    assert.equal(JSON.parse((await runCutover('checkpoint', sourceName)).stdout).id, marker.id);
    assert.equal(JSON.parse((await runCutover('verify-restore', restoredName)).stdout).verified, true);
    assert.equal(JSON.parse((await runCutover('activate-restored', restoredName)).stdout).phase, 'active');
    assert.equal((await cutover.control(source)).phase,'retired');
    assert.equal((await cutover.activateRestored(source,restored,checkpoint)).phase,'active');
    await assert.rejects(cutover.pause(source,marker.id),/zoo-cutover-state/);
    await assert.rejects(cutover.assertStartup(source,true,marker.id),/zoo-activation-required/);
    await mongoose.disconnect();
    await mongoose.connect(uri,{dbName:restoredName});
    assert.deepEqual(await hunting.hunt(huntAction),hunt);
    assert.equal((await User.findOne({userId:'rollback-a'})).balance,11074);
    assert.equal(await settleCard(User, card), true);
    assert.equal(await settleCard(User, rejected), false);
    assert.equal(await settleCard(User, draw), true);
    await assert.rejects(settleCard(User, { ...card, net: 500 }), { code: 'card-operation-conflict' });
    await assert.rejects(settleCard(User, { ...draw, mode: 'pvp', winnerId: 'rollback-a', loserId: 'rollback-b' }), { code: 'card-operation-conflict' });
    assert.equal((await User.findOne({userId:'rollback-a'})).balance,11074);
    assert.equal((await User.findOne({userId:'rollback-b'})).balance,9870);
    assert.deepEqual(await restored.collection(collectionName).find().sort({ _id: 1 }).toArray(), cardRows);
    await trading.close(action('rollback-a'),'market',market.id);
    assert.equal((await User.findOne({userId:'rollback-a'})).zooV2.owned.rabbit,3+Number(hunt.caught[0]==='rabbit'));
  } finally {
    await mongoose.disconnect();
    for (const db of [restored,old,source]) await db.dropDatabase();
    await client.close();
    await rm(evidence,{ recursive:true, force:true });
  }
});
