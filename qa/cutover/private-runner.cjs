'use strict';
const fs=require('node:fs'),path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
const {isDeepStrictEqual:equal}=require('node:util');
const {createInterface}=require('node:readline/promises');
const {mongo:{MongoClient,BSON}}=require('mongoose');
const policy=require('./private-policy.cjs');
const {privatePath,readPrivate,loadBackup,snapshot,compareCollections}=require('./private-snapshot.cjs');
const {verifyUsers,round,integer}=require('./coin-conservation.cjs');
const {recoverMines}=require('./mines-recovery.cjs');
const migration=require('../../utils/zoo/migration');
const cutover=require('../../utils/zoo/cutover');
const {requireOk,hash,CANDIDATE,PHASES,prod}=policy;
const root=path.resolve(__dirname,'../..');
const plain=x=>BSON.deserialize(BSON.serialize(x));
function checkedRevision(){
  const git=args=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  const revision=git(['rev-parse','HEAD']);
  requireOk(!git(['status','--porcelain','--untracked-files=all']),'dirty-runner-source');
  requireOk(!git(['diff','--name-only',CANDIDATE,revision,'--','.',':(exclude)qa/**',':(exclude).github/**']),'candidate-source-drift');
  return revision;
}
function verifyProjection(before,after){
  const byId=new Map(after.map(x=>[BSON.EJSON.stringify(x._id,{relaxed:false}),plain(x)]));
  for(const raw of before){
    const old=plain(raw),p=migration.migrateUser(old);
    requireOk(!p.state.quarantine?.length&&!p.unresolvedRepairs?.length,'migration-quarantine');
    const actual=byId.get(BSON.EJSON.stringify(raw._id,{relaxed:false}));
    requireOk(actual&&equal(actual.zooV2,plain({state:p.state}).state),'zoo-projection-mismatch');
    for(const [k,v] of Object.entries(migration.summarizeState(p.state)))requireOk(actual[k]===v,'zoo-valuation-mismatch');
    requireOk(!migration.migrateUser(actual).changed,'migration-not-idempotent');
  }
}
function validateBaseline(b0){
  verifyUsers(b0.users,b0.users);
  for(const raw of b0.users){
    const projected=migration.migrateUser(plain(raw));
    requireOk(!projected.state.quarantine?.length&&!projected.unresolvedRepairs?.length,'migration-quarantine');
    const r=round(raw);if(r)requireOk(Number.isSafeInteger(integer(raw.balance)+r.payout),'payout-overflow');
  }
}
async function paused(db,id){
  const m=await cutover.control(db);
  requireOk(m?.id===id&&m.phase==='paused'&&m.protocol===1&&m.generation===1,'paused-marker-mismatch');
  await cutover.assertWriterFences(db,m);
  requireOk(await db.collection('zoo_cutover').countDocuments()===33,'unexpected-cutover-rows');
  return m;
}
function runMigration(uri,dbName,apply){
  const env={PATH:process.env.PATH,HOME:process.env.HOME,ZOO_MIGRATION_URI:uri,ZOO_MIGRATION_DB:dbName};
  const r=spawnSync(process.execPath,['scripts/zoo-migrate.js',...(apply?['--apply']:[])],{cwd:root,env,encoding:'utf8',maxBuffer:16*1024*1024});
  requireOk(r.status===0&&!r.error,'candidate-migration-failed');
  const match=r.stderr.match(/Zoo migration: (?:apply|dry run) \| checked (\d+) \| written (\d+)/);
  requireOk(match,'migration-summary-missing');
  const rows=r.stdout.trim()?r.stdout.trim().split('\n').map(x=>JSON.parse(x)):[];
  requireOk(rows.length===Number(match[1])&&rows.every(x=>Array.isArray(x.after?.quarantined)&&x.after.quarantined.length===0),'migration-report-review-required');
  return {checked:Number(match[1]),written:Number(match[2]),changed:rows.filter(x=>x.changed).length};
}
async function executePhase({db,uri,phase,e,b0,b1,checkpointFile}){
  validateBaseline(b0);
  const current=await snapshot(db);
  const afterMarker={allowMarker:true,changedUsers:true,allowQuizExpiry:phase==='recover'||phase==='checkpoint'||phase==='activate'};
  if(phase==='preflight'||phase==='prepare'){
    compareCollections(b0,current);
    requireOk(!await cutover.control(db),'unexpected-existing-marker');
    requireOk(!await db.collection('animal_transactions').findOne({}, {projection:{_id:1}}),'unexpected-v2-receipts');
    if(phase==='preflight'){
      const report=runMigration(uri,db.databaseName,false);
      requireOk(report.checked===b0.users.length&&report.written===0,'preflight-count-mismatch');
      compareCollections(b0,await snapshot(db));
      return {phase,...report};
    }
    const marker=await cutover.prepare(db);
    await paused(db,marker.id);
    compareCollections(b0,await snapshot(db),{allowMarker:true});
    return {phase,markerId:marker.id,generation:marker.generation};
  }
  await paused(db,e.markerId);
  compareCollections(b0,current,afterMarker);
  if(phase==='apply'){
    // A partial failed apply is a review event, never silently replay it.
    compareCollections(b0,current,{allowMarker:true});
    const report=runMigration(uri,db.databaseName,true);
    requireOk(report.checked===b0.users.length,'migration-count-mismatch');
    const next=await snapshot(db);
    compareCollections(b0,next,afterMarker);
    verifyUsers(b0.users,next.users);verifyProjection(b0.users,next.users);
    const dry=runMigration(uri,db.databaseName,false);
    requireOk(dry.checked===b0.users.length&&dry.changed===0&&dry.written===0,'migration-not-idempotent');
    await paused(db,e.markerId);
    return {phase,...report,remainingProjectedChanges:dry.changed};
  }
  verifyProjection(b0.users,current.users);
  if(phase==='recover'){
    // Prevalidate all rows before the first credit; safe replay of a partial
    // recovery only when each player matches exactly one authorized outcome.
    const live=new Map(current.users.map(x=>[BSON.EJSON.stringify(x._id,{relaxed:false}),x]));
    requireOk(live.size===b0.users.length,'player-count-mismatch');
    for(const raw of b0.users){
      const actual=live.get(BSON.EJSON.stringify(raw._id,{relaxed:false}));
      requireOk(actual,'player-missing');
      verifyUsers([raw],[actual],{recovered:!!round(raw)&&actual.minesRound==null});
    }
    let credited=0,already=0;
    for(const raw of b0.users){
      if(!round(raw))continue;
      const outcome=await recoverMines(db,e.markerId,raw);
      if(outcome==='recovered')credited++;
      else if(outcome==='already-recovered')already++;
      else throw Error('unexpected-recovery-outcome');
    }
    const next=await snapshot(db);
    compareCollections(b0,next,afterMarker);verifyProjection(b0.users,next.users);
    const coins=verifyUsers(b0.users,next.users,{recovered:true});
    await paused(db,e.markerId);
    return {phase,credited,already,...coins};
  }
  const coins=verifyUsers(b0.users,current.users,{recovered:true});
  await cutover.verifyEscrowReferences(db);
  if(phase==='checkpoint'){
    const cp=await cutover.checkpoint(db);
    fs.writeFileSync(checkpointFile,JSON.stringify(cp,null,2)+'\n',{mode:0o600,flag:'wx'});
    return {phase,checkpointSha256:hash(readPrivate(checkpointFile)),...coins};
  }
  requireOk(phase==='activate'&&b1,'unsupported-phase');
  compareCollections(b1,current);
  const raw=readPrivate(checkpointFile);
  requireOk(hash(raw)===e.checkpointSha256,'checkpoint-digest-mismatch');
  const cp=JSON.parse(raw);
  requireOk(cp.id===e.markerId&&cp.generation===1&&cp.source===db.databaseName,'checkpoint-identity-mismatch');
  const active=await cutover.activate(db,cp);
  return {phase,markerId:active.id,generation:active.generation,...coins};
}
function rejectUnsafeHost(env=process.env){
  requireOk(!env.CI&&!env.GITHUB_ACTIONS&&!env.RENDER&&!env.RENDER_SERVICE_ID&&!env.RENDER_GIT_COMMIT,'hosted-ci-refused');
  requireOk(!['NODE_OPTIONS','NODE_PATH','NODE_EXTRA_CA_CERTS','NODE_TLS_REJECT_UNAUTHORIZED','SSL_CERT_FILE','SSL_CERT_DIR','LD_PRELOAD','LD_LIBRARY_PATH','MONGO_URI','DISCORD_TOKEN','ZOO_ADMIN_URI','ZOO_MIGRATION_URI','ZOO_SOURCE_URI'].some(k=>env[k]),'unsafe-inherited-environment');
}
async function main(){
  rejectUnsafeHost();
  requireOk(process.stdin.isTTY&&process.stdout.isTTY,'interactive-private-terminal-required');
  requireOk(process.versions.node==='24.24.0','node-version-mismatch');
  const [phase,work,...extra]=process.argv.slice(2);
  requireOk(PHASES.includes(phase)&&work&&!extra.length,'usage');
  const dir=path.resolve(work);
  requireOk(dir!==root&&!dir.startsWith(root+path.sep),'workspace-must-be-outside-repository');
  privatePath(dir,true);
  const revision=checkedRevision();
  const approvalFile=path.join(dir,phase+'.approval.json');
  const approvalRaw=readPrivate(approvalFile,64*1024);
  const e=policy.requireApproval(JSON.parse(approvalRaw),{phase,revision});
  const b0=loadBackup(path.join(dir,'B0'),e.b0ManifestSha256,e.b0EncryptedSha256,path.join(dir,'B0.enc'));
  const b1=phase==='activate'?loadBackup(path.join(dir,'B1'),e.b1ManifestSha256,e.b1EncryptedSha256,path.join(dir,'B1.enc')):null;
  const fingerprint=hash(approvalRaw);
  const rl=createInterface({input:process.stdin,output:process.stdout});
  let reply;
  try{
    console.log('Keo/test; '+phase+'; candidate '+CANDIDATE+'; approval SHA256 '+fingerprint);
    reply=await rl.question('Type APPROVE '+phase+' '+fingerprint+' only after independent evidence and owner authorization: ');
  }finally{rl.close();}
  requireOk(reply==='APPROVE '+phase+' '+fingerprint,'operator-confirmation-required');
  policy.requireApproval(e,{phase,revision:checkedRevision()});
  requireOk(hash(readPrivate(approvalFile,64*1024))===fingerprint,'approval-file-changed');
  requireOk(!fs.existsSync(path.join(dir,phase+'.result.json')),'phase-receipt-already-exists');
  const lock=path.join(dir,'runner.lock');
  const fd=fs.openSync(lock,'wx',0o600);
  fs.closeSync(fd);
  let client,success=false;
  try{
    const uri=process.env.KEO_PRIVATE_URI;
    delete process.env.KEO_PRIVATE_URI;
    const user=policy.validateUri(uri,phase);
    client=new MongoClient(uri,{tls:true,tlsAllowInvalidCertificates:false,tlsAllowInvalidHostnames:false,serverSelectionTimeoutMS:15000,maxPoolSize:2,retryWrites:true,readPreference:'primary'});
    policy.checkOptions(client.options,user);
    await client.connect();
    const db=await policy.verifyIdentity(client,phase,user);
    policy.requireApproval(e,{phase,revision});
    const result=await executePhase({db,uri,phase,e,b0,b1,checkpointFile:path.join(dir,'B1-checkpoint.json')});
    const receipt={...result,runnerRevision:revision,candidate:CANDIDATE,approvalSha256:fingerprint,completedAt:new Date().toISOString()};
    fs.writeFileSync(path.join(dir,phase+'.result.json'),JSON.stringify(receipt,null,2)+'\n',{mode:0o600,flag:'wx'});
    console.log(JSON.stringify(receipt));success=true;
  }finally{
    await client?.close();
    // On any failed or uncertain operation keep lock: a reviewer must reconcile
    // current state and obtain fresh authorization before clearing it.
    if(success)fs.unlinkSync(lock);
  }
}
module.exports={executePhase,verifyProjection,validateBaseline,rejectUnsafeHost};
if(require.main===module)main().catch(()=>{console.error('Private runner BLOCKED. No automatic retry; reconcile any uncertain write before proceeding.');process.exitCode=1;});
