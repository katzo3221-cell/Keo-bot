'use strict';
// Explicit synthetic localhost target; no real URI or production data accepted.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {mongo:{MongoClient,BSON}}=require('mongoose');
const {hash,CANDIDATE,validateUri,checkOptions,verifyIdentity}=require('./private-policy.cjs');
const {snapshot,loadBackup}=require('./private-snapshot.cjs');
const {executePhase}=require('./private-runner.cjs');
const profile={db:'keo_private_rehearsal',auth:'keo_private_rehearsal',set:'rs0',hosts:['localhost:27017'],reader:'synthetic_private_reader',writer:'synthetic_private_writer',tls:false};
const uri=(name,pwd)=>'mongodb://'+name+':'+pwd+'@localhost:27017/'+profile.db+'?authSource='+profile.auth+'&replicaSet=rs0&directConnection=true';
const write=uri(profile.writer,'synthetic-private-writer-only'),read=uri(profile.reader,'synthetic-private-reader-only');
let w,r,dir,stage='environment';
async function mockBackup(db,name){
  // Real raw BSON and catalog digests, synthetic ciphertext placeholder.
  // No claim of encryption or restore verification by this test.
  const snap=await snapshot(db),target=path.join(dir,name);
  fs.mkdirSync(target,{mode:0o700});
  const put=(file,value)=>fs.writeFileSync(file,value,{mode:0o600,flag:'wx'});
  const rows=[],catalog=[];
  for(const [key,val] of snap.collections){
    const raw=Buffer.concat(await db.collection(key).find({},{raw:true}).sort({_id:1}).toArray());
    assert.equal(hash(raw),val.sha256);
    const entry=BSON.EJSON.parse(val.metadata,{relaxed:false});catalog.push(entry);
    const meta=Buffer.from(BSON.EJSON.stringify({options:entry.info.options??{},indexes:entry.indexes,collectionName:key,type:'collection'},{relaxed:false})+'\n');
    put(path.join(target,key+'.bson'),raw);put(path.join(target,key+'.metadata.json'),meta);
    rows.push({name:key,count:val.count,bytes:raw.length,sha256:hash(raw),metadataSha256:hash(meta),indexCount:entry.indexes.length});
  }
  const cat=BSON.EJSON.stringify(catalog,{relaxed:false})+'\n';
  put(path.join(target,'catalog.ejson'),cat);
  const mf=JSON.stringify({status:'BACKUP_CREATED',candidate:CANDIDATE,source:'Keo/test',checks:{snapshotCounts:true,bsonChecksums:true,catalogBeforeAfter:true},collections:rows,catalogSha256:hash(cat),totalBsonBytes:rows.reduce((n,v)=>n+v.bytes,0),totalDocuments:rows.reduce((n,v)=>n+v.count,0)})+'\n';
  put(path.join(target,'manifest.json'),mf);
  const fake='SYNTHETIC-CIPHERTEXT-PLACEHOLDER-'+name,enc=path.join(dir,name+'.enc');put(enc,fake);
  assert.throws(()=>loadBackup(target,'0'.repeat(64),hash(fake),enc));
  assert.throws(()=>loadBackup(target,hash(mf),'0'.repeat(64),enc));
  return loadBackup(target,hash(mf),hash(fake),enc);
}
async function main(){
  assert.ok(!['MONGO_URI','DISCORD_TOKEN','ZOO_ADMIN_URI','ZOO_MIGRATION_URI','ZOO_SOURCE_URI','KEO_PRIVATE_URI'].some(k=>process.env[k]));
  stage='identity';
  w=new MongoClient(write,{serverSelectionTimeoutMS:5000});r=new MongoClient(read,{serverSelectionTimeoutMS:5000});
  checkOptions(w.options,validateUri(write,'prepare',profile),profile);
  checkOptions(r.options,validateUri(read,'preflight',profile),profile);
  await Promise.all([w.connect(),r.connect()]);
  for(const [label,client] of [['writer',w],['reader',r]]){
    const info=(await client.db('admin').command({connectionStatus:1,showPrivileges:true})).authInfo;
    console.log('SYNTHETIC_ROLE_PRIVILEGES '+label+' '+JSON.stringify(info.authenticatedUserPrivileges));
  }
  const db=await verifyIdentity(w,'prepare',profile.writer,profile);
  const ro=await verifyIdentity(r,'preflight',profile.reader,profile);
  await assert.rejects(verifyIdentity(r,'prepare',profile.writer,profile));
  stage='seed';
  assert.equal((await db.listCollections().toArray()).length,0);
  await db.collection('users').insertMany([
    {userId:'synthetic-a',balance:1000,zoo:{worm:7},minesRound:{id:'round-a',payout:75},items:[],storedItems:{},itemUses:{},battleTeam:[],collectedAnimals:['worm']},
    {userId:'synthetic-b',balance:2500,zoo:{worm:3},items:[],storedItems:{},itemUses:{},battleTeam:[]}
  ]);
  await db.collection('quiz_awards').insertOne({_id:'synthetic-existing-receipt'});
  dir=fs.mkdtempSync(path.join(os.tmpdir(),'keo-private-runner-'));
  const checkpointFile=path.join(dir,'B1-checkpoint.json');
  stage='B0';
  const b0=await mockBackup(db,'B0');
  const run=(phase,e={},extra={})=>executePhase({db:phase==='preflight'?ro:db,uri:phase==='preflight'?read:write,phase,e,b0,checkpointFile,...extra});
  stage='preflight';
  assert.equal((await run('preflight')).checked,2);
  stage='prepare';
  const prepared=await run('prepare'),e={markerId:prepared.markerId};
  await assert.rejects(run('prepare'));
  stage='apply';
  assert.equal((await run('apply',e)).remainingProjectedChanges,0);
  await assert.rejects(run('apply',e));
  stage='recover';
  const first=await run('recover',e);assert.equal(first.credited,1);assert.equal(first.balanceAfter,'3575');
  const replay=await run('recover',e);assert.equal(replay.credited,0);assert.equal(replay.already,1);
  stage='checkpoint';
  const checkpoint=await run('checkpoint',e);
  const b1=await mockBackup(db,'B1');
  stage='activation-rejection';
  await assert.rejects(run('activate',{...e,checkpointSha256:'0'.repeat(64)},{b1}));
  await db.collection('quiz_awards').insertOne({_id:'synthetic-unexpected-write'});
  await assert.rejects(run('activate',{...e,checkpointSha256:checkpoint.checkpointSha256},{b1}));
  await db.collection('quiz_awards').deleteOne({_id:'synthetic-unexpected-write'});
  stage='activate';
  assert.equal((await run('activate',{...e,checkpointSha256:checkpoint.checkpointSha256},{b1})).generation,2);
  assert.equal(await db.collection('users').countDocuments(),2);
  assert.equal((await db.collection('users').findOne({userId:'synthetic-a'})).balance,1075);
  console.log('PRIVATE_RUNNER_REHEARSAL '+JSON.stringify({authenticatedRestrictedRoles:true,rawBackupBinding:true,preflight:true,prepare:true,apply:true,recoveryReplaySafe:true,checkpoint:true,staleEvidenceRejected:true,activation:true,productionAccess:false}));
}
main().catch(err=>{console.error('PRIVATE_RUNNER_REHEARSAL_BLOCKED '+stage+' '+String(err?.message??'').slice(0,160));process.exitCode=1;}).finally(async()=>{await Promise.allSettled([w?.close(),r?.close()]);if(dir)fs.rmSync(dir,{recursive:true,force:true});});
