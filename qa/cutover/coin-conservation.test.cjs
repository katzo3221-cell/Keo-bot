'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mongo:{BSON}}=require('mongoose');
const {verifyUsers,load}=require('./coin-conservation.cjs');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{createHash}=require('node:crypto');
const row=(id,balance,extra={})=>({_id:id,userId:id,balance,zoo:{worm:7},items:['sword1'],...extra});
const old=()=>[row('a',100,{minesRound:{id:'r1',payout:25}}),row('b',200)];
const after=()=>[row('a',125,{minesRound:null,lastMinesSettlement:{id:'r1',payout:25},zooV2:{version:2}}),row('b',200)];
test('migration preserves every player including pending payout',()=>{
 const a=old(),b=old();b[0].zooV2={version:2};assert.equal(verifyUsers(a,b).balanceAfter,'300');
});
test('one lost coin cannot be hidden by another player increase',()=>{
 const a=old(),b=old();b[0].balance--;b[1].balance++;assert.throws(()=>verifyUsers(a,b),/balance-changed/);
});
test('exact payout and receipt reconciliation',()=>assert.deepEqual(verifyUsers(old(),after(),{recovered:true}),{players:2,pendingRounds:1,balanceBefore:'300',balanceAfter:'325',persistedPayouts:'25',recovered:true,pass:true}));
test('missing payout, duplicate payout and stale receipt rejected',()=>{
 for(const amount of [100,150]){const b=after();b[0].balance=amount;assert.throws(()=>verifyUsers(old(),b,{recovered:true}),/recovered-balance/);}
 const b=after();b[0].lastMinesSettlement.id='wrong';assert.throws(()=>verifyUsers(old(),b,{recovered:true}),/receipt-id/);
});
test('duplicate IDs, changed identity and missing users rejected',()=>{
 const a=old();assert.throws(()=>verifyUsers(a,[a[0],a[0]]),/duplicate-user/);
 assert.throws(()=>verifyUsers(a,[a[0]]),/player-count/);
 const b=old();b[0].userId='other';assert.throws(()=>verifyUsers(a,b),/identity/);
});
test('unapproved animal or item change rejected',()=>{
 const b=after();b[0].zoo.worm=6;assert.throws(()=>verifyUsers(old(),b,{recovered:true}),/legacy-field/);
});
test('ambiguous round and unsafe amounts block',()=>{
 const a=old();a[0].lastMinesSettlement={id:'r1',payout:25};assert.throws(()=>verifyUsers(a,a),/ambiguous/);
 const b=old();b[1].balance=Number.MAX_SAFE_INTEGER+1;assert.throws(()=>verifyUsers(b,b),/invalid-balance/);
});
test('checks raw BSON length and manifest hash before offline verification',()=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'keo-coin-test-'));
 try{
  const rows=old(),raw=Buffer.concat(rows.map(v=>BSON.serialize(v)));
  fs.writeFileSync(path.join(d,'users.bson'),raw);
  fs.writeFileSync(path.join(d,'manifest.json'),JSON.stringify({status:'BACKUP_CREATED',checks:{snapshotCounts:true,bsonChecksums:true,catalogBeforeAfter:true},collections:[{name:'users',count:rows.length,bytes:raw.length,sha256:createHash('sha256').update(raw).digest('hex')}]}));
  assert.equal(verifyUsers(load(d),load(d)).players,2);
  raw[5]^=1;fs.writeFileSync(path.join(d,'users.bson'),raw);
  assert.throws(()=>load(d),/hash-mismatch/);
 }finally{fs.rmSync(d,{recursive:true,force:true});}
});
