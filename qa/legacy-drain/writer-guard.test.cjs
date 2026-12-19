'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {mongo:{MongoClient}}=require('mongoose');
const {createWriterGuard,COLLECTION,KEY}=require('../../utils/legacyWriterGuard');
// Fixed disposable local target; never accept an environment URI.
const URI='mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true';
let client;
before(async()=>{
  assert.ok(!process.env.MONGO_URI&&!process.env.ZOO_ADMIN_URI&&!process.env.DISCORD_TOKEN&&!process.env.ZOO_MIGRATION_URI);
  client=await new MongoClient(URI,{serverSelectionTimeoutMS:5000}).connect();
  const hello=await client.db('admin').command({hello:1});
  assert.equal(hello.setName,'rs0');assert.deepEqual(hello.hosts,['localhost:27017']);
});
after(async()=>{await client?.close();});
async function fresh(){
  const db=client.db('legacy_guard_'+randomUUID().replaceAll('-',''));
  return {db,ticket:randomUUID()};
}
async function provision(db,ticket){
  await db.collection(COLLECTION).insertOne({_id:KEY,protocol:1,phase:'authorized',ticket},{writeConcern:{w:'majority'}});
}
test('missing and mismatched ticket cannot acquire writer',async()=>{
  const {db,ticket}=await fresh();
  await assert.rejects(createWriterGuard(db).claim(ticket),/claim-refused/);
  await provision(db,ticket);
  await assert.rejects(createWriterGuard(db).claim(randomUUID()),/claim-refused/);
  assert.equal((await db.collection(COLLECTION).findOne({_id:KEY})).phase,'authorized');
});
test('concurrent claims allow exactly one bridge; crash cannot auto-takeover',async()=>{
  const {db,ticket}=await fresh();await provision(db,ticket);
  const a=createWriterGuard(db),b=createWriterGuard(db);
  const results=await Promise.allSettled([a.claim(ticket),b.claim(ticket)]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(results.filter(x=>x.status==='rejected').length,1);
  await assert.rejects(createWriterGuard(db).claim(ticket),/claim-refused/);
  assert.equal((await db.collection(COLLECTION).findOne({_id:KEY})).phase,'running');
});
test('durable close and seal prevent restart; no reuse after clean shutdown',async()=>{
  const {db,ticket}=await fresh();await provision(db,ticket);
  const g=createWriterGuard(db);await g.claim(ticket);await g.checkRunning();
  await assert.rejects(g.seal(),/seal-refused/);
  await g.close();await g.close();
  await assert.rejects(g.checkRunning(),/ownership-lost/);
  await assert.rejects(createWriterGuard(db).claim(ticket),/claim-refused/);
  await g.seal();
  assert.equal((await db.collection(COLLECTION).findOne({_id:KEY})).phase,'sealed');
  await assert.rejects(createWriterGuard(db).claim(ticket),/claim-refused/);
});
test('paused, active, retired or malformed cutover data prevents claim',async()=>{
  for(const phase of ['paused','active','retired','malformed']){
    const {db,ticket}=await fresh();await provision(db,ticket);
    await db.collection('zoo_cutover').insertOne({_id:'control',phase});
    await assert.rejects(createWriterGuard(db).claim(ticket),/cutover-present/);
    assert.equal((await db.collection(COLLECTION).findOne({_id:KEY})).phase,'authorized');
  }
});
test('V2 receipts prevent legacy startup even if marker absent',async()=>{
  const {db,ticket}=await fresh();await provision(db,ticket);
  await db.collection('animal_transactions').insertOne({_id:'synthetic'});
  await assert.rejects(createWriterGuard(db).claim(ticket),/v2-receipts-present/);
});
test('interrupted post-claim startup strands ticket rather than releasing it',async()=>{
  const {db,ticket}=await fresh();await provision(db,ticket);
  const g=createWriterGuard(db);await g.claim(ticket);
  await db.collection('zoo_cutover').insertOne({_id:'control',phase:'paused'});
  await assert.rejects(g.checkRunning(),/cutover-present/);
  await assert.rejects(createWriterGuard(db).claim(ticket),/cutover-present/);
  assert.equal((await db.collection(COLLECTION).findOne({_id:KEY})).phase,'running');
});
