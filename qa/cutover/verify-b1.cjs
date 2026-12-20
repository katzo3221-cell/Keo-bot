'use strict';
const fs=require('node:fs'),path=require('node:path');
const {isDeepStrictEqual:equal}=require('node:util');
const {mongo:{MongoClient}}=require('mongoose');
const p=require('./private-policy.cjs'),s=require('./private-snapshot.cjs'),r=require('./private-runner.cjs');
const {verifyUsers}=require('./coin-conservation.cjs');
const c=require('../../utils/zoo/cutover');
const w=path.join(process.env.HOME,'keo-private'),ok=p.requireOk;
const read=n=>s.readPrivate(path.join(w,n)),json=n=>JSON.parse(read(n));
function load(phase){
 const b=json(phase+'.restore.json');
 ok(b.phase===phase&&b.isolatedRestoreVerified===true&&b.encryptionRoundtripVerified===true,'restore-evidence-required');
 return s.loadBackup(path.join(w,phase),b.manifestSha256,b.encryptedSha256,path.join(w,phase+'.enc'));
}
async function main(){
 r.rejectUnsafeHost();
 ok(!fs.existsSync(path.join(w,'runner.lock')),'runner-locked');
 const b0=load('B0'),b1=load('B1'),cp=json('B1-checkpoint.json'),receipt=json('checkpoint.result.json'),approval=read('checkpoint.approval.json'),e=JSON.parse(approval);
 ok(receipt.phase==='checkpoint'&&receipt.candidate===p.CANDIDATE&&receipt.approvalSha256===p.hash(approval)&&receipt.checkpointSha256===p.hash(read('B1-checkpoint.json'))&&cp.id===e.markerId&&cp.generation===1&&cp.source==='test','checkpoint-evidence-mismatch');
 const b=json('B0.restore.json');ok(e.b0ManifestSha256===b.manifestSha256&&e.b0EncryptedSha256===b.encryptedSha256,'b0-evidence-mismatch');
 const pw=fs.readFileSync(3,'utf8').replace(/\n$/,'');
 const t=p.prod,uri='mongodb://'+t.reader+':'+encodeURIComponent(pw)+'@'+t.hosts.join(',')+'/'+t.db+'?authSource=admin&replicaSet='+t.set+'&tls=true';
 const user=p.validateUri(uri,'preflight'),client=new MongoClient(uri,{serverSelectionTimeoutMS:15000,maxPoolSize:2});
 try{
  p.checkOptions(client.options,user);await client.connect();
  const db=await p.verifyIdentity(client,'preflight',user);
  const marker=await c.control(db);
  ok(marker?.id===cp.id&&marker.phase==='paused'&&marker.generation===1&&marker.protocol===1,'paused-marker-mismatch');
  await c.assertWriterFences(db,marker);
  ok(await db.collection('zoo_cutover').countDocuments()===33,'unexpected-cutover-rows');
  const live=await s.snapshot(db);
  s.compareCollections(b0,live,{allowMarker:true,changedUsers:true,allowQuizExpiry:true});
  s.compareCollections(b1,live);
  r.verifyProjection(b0.users,b1.users);
  const coins=verifyUsers(b0.users,b1.users,{recovered:true});
  ok(coins.players===221&&coins.pendingRounds===0&&coins.persistedPayouts==='0'&&coins.balanceBefore===coins.balanceAfter&&coins.pass===true,'coin-conservation-failed');
  await c.verifyEscrowReferences(db);
  ok(equal(cp,await c.checkpoint(db)),'checkpoint-changed');
  s.compareCollections(live,await s.snapshot(db));
  console.log(JSON.stringify(coins));
  console.log('KEO_FINAL_DATA_VERIFICATION_PASS');
 }finally{await client.close();}
}
main().catch(e=>{console.error('B1 verification blocked:',/^[a-z0-9-]+$/.test(e.message)?e.message:e.name);process.exitCode=1;});
