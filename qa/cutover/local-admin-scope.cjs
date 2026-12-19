'use strict';
// LOCAL synthetic scope rehearsal only. No production URI accepted.
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {MongoClient}=require('mongoose').mongo;
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {recoverMines}=require('./mines-recovery.cjs');
const {verifyUsers}=require('./coin-conservation.cjs');
const DB='keo_admin_rehearsal';
const other='keo_scope_negative';
const uri=(user,password)=>'mongodb://'+user+':'+password+'@127.0.0.1:27017/'+DB+'?authSource='+DB+'&replicaSet=rs0&directConnection=true';
const write=uri('synthetic_writer','synthetic-local-writer-only');
const read=uri('synthetic_reader','synthetic-local-reader-only');
let w,r,dir,stage='environment';
function cli(file,args,connection){
  const child=spawnSync(process.execPath,[file,...args],{cwd:process.cwd(),encoding:'utf8',maxBuffer:8*1024*1024,env:{PATH:process.env.PATH,HOME:process.env.HOME,ZOO_ADMIN_URI:connection,ZOO_ADMIN_DB:DB,ZOO_MIGRATION_URI:connection,ZOO_MIGRATION_DB:DB}});
  assert.equal(child.status,0,'candidate CLI failed');
  return child;
}
async function main(){
  assert.ok(!['MONGO_URI','DISCORD_TOKEN','ZOO_ADMIN_URI','ZOO_MIGRATION_URI','ZOO_SOURCE_URI'].some(k=>process.env[k]));
  stage='identity';
  w=await new MongoClient(write,{serverSelectionTimeoutMS:5000}).connect();
  r=await new MongoClient(read,{serverSelectionTimeoutMS:5000}).connect();
  for(const [client,role,user] of [[w,'readWrite','synthetic_writer'],[r,'read','synthetic_reader']]){
    const db=client.db(DB);
    const hello=await db.command({hello:1});
    assert.equal(hello.setName,'rs0');assert.deepEqual(hello.hosts,['localhost:27017']);
    const info=await db.command({connectionStatus:1,showPrivileges:true});
    assert.deepEqual(info.authInfo.authenticatedUsers,[{user,db:DB}]);
    assert.deepEqual(info.authInfo.authenticatedUserRoles,[{role,db:DB}]);
  }
  stage='scope-negative';
  const denied=e=>e?.code===13;
  await assert.rejects(w.db(other).collection('sentinel').insertOne({_id:1}),denied);
  await assert.rejects(w.db(other).collection('sentinel').findOne({}),denied);
  await assert.rejects(r.db(DB).collection('users').insertOne({_id:'forbidden'}),denied);
  stage='synthetic-seed';
  const users=w.db(DB).collection('users');
  assert.equal(await users.countDocuments(),0);
  await users.insertOne({userId:'synthetic-local-user',balance:12345,minesRound:{id:'local-mines-1',payout:75},zoo:{worm:7},discoveredAnimals:['worm'],items:[],storedItems:{},itemUses:{},battleTeam:[]});
  stage='readonly-preflight';
  const before=await users.findOne({userId:'synthetic-local-user'});
  const dry=cli('scripts/zoo-migrate.js',[],read);
  assert.match(dry.stderr,/checked 1 \| written 0/);
  assert.deepEqual(await users.findOne({userId:'synthetic-local-user'}),before);
  stage='paused-prepare';
  const marker=JSON.parse(cli('scripts/zoo-cutover.js',['prepare'],write).stdout);
  assert.equal(marker.phase,'paused');
  assert.equal(await w.db(DB).collection('zoo_cutover').countDocuments(),33);
  stage='apply';
  assert.match(cli('scripts/zoo-migrate.js',['--apply'],write).stderr,/checked 1 \| written 1/);
  const migrated=await users.findOne({userId:'synthetic-local-user'});
  assert.equal(migrated.balance,12345);assert.equal(migrated.zooV2.version,2);assert.equal(migrated.zooV2.owned.worm,7);
  assert.match(cli('scripts/zoo-migrate.js',['--apply'],write).stderr,/checked 1 \| written 0/);
  assert.deepEqual(await users.findOne({userId:'synthetic-local-user'}),migrated);
  stage='persisted-mines-recovery';
  verifyUsers([before],[migrated]);
  const outcomes=await Promise.all([recoverMines(w.db(DB),marker.id,before),recoverMines(w.db(DB),marker.id,before)]);
  assert.deepEqual(outcomes.sort(),['already-recovered','recovered']);
  const recovered=await users.findOne({userId:'synthetic-local-user'});
  verifyUsers([before],[recovered],{recovered:true});
  assert.equal(await recoverMines(w.db(DB),marker.id,before),'already-recovered');
  assert.deepEqual(await users.findOne({userId:'synthetic-local-user'}),recovered);
  stage='checkpoint-activation';
  dir=fs.mkdtempSync(path.join(os.tmpdir(),'keo-synthetic-admin-'));
  const checkpoint=path.join(dir,'B1.json');
  cli('scripts/zoo-cutover.js',['checkpoint',checkpoint],write);
  const active=JSON.parse(cli('scripts/zoo-cutover.js',['activate',checkpoint],write).stdout);
  assert.equal(active.phase,'active');assert.equal(active.id,marker.id);
  console.log('LOCAL_ADMIN_SCOPE_RESULT '+JSON.stringify({readOnlyPreflight:true,restrictedWriter:true,otherDatabaseAccessDenied:true,readerWriteDenied:true,prepare:true,apply:true,idempotency:true,persistedMinesRecoveredExactlyOnce:true,perPlayerCoinConservation:true,checkpoint:true,activation:true,productionAccess:false}));
}
main().catch(()=>{console.error('LOCAL_ADMIN_SCOPE_BLOCKED '+stage);process.exitCode=1;}).finally(async()=>{await Promise.allSettled([w?.close(),r?.close()]);if(dir)fs.rmSync(dir,{recursive:true,force:true});});
