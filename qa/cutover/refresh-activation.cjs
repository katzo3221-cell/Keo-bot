'use strict';
const fs=require('node:fs'),path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
const {isDeepStrictEqual:equal}=require('node:util');
const {mongo:{MongoClient}}=require('mongoose');
const p=require('./private-policy.cjs'),s=require('./private-snapshot.cjs'),r=require('./private-runner.cjs'),c=require('../../utils/zoo/cutover');
const {verifyUsers}=require('./coin-conservation.cjs');
const w=path.join(process.env.HOME,'keo-private'),ok=p.requireOk;
const read=n=>s.readPrivate(path.join(w,n)),json=n=>JSON.parse(read(n)),exists=n=>fs.existsSync(path.join(w,n));
function load(phase){
 const b=json(phase+'.restore.json');
 ok(b.phase===phase&&b.isolatedRestoreVerified===true&&b.encryptionRoundtripVerified===true,'restore-evidence-required');
 return s.loadBackup(path.join(w,phase),b.manifestSha256,b.encryptedSha256,path.join(w,phase+'.enc'));
}
function verifyCheckpointReceipt(){
 const raw=read('checkpoint.approval.json'),e=JSON.parse(raw),v=json('checkpoint.result.json'),cp=json('B1-checkpoint.json');
 ok(v.phase==='checkpoint'&&v.candidate===p.CANDIDATE&&v.approvalSha256===p.hash(raw)&&v.checkpointSha256===p.hash(read('B1-checkpoint.json'))&&v.pass===true&&v.players===221&&v.pendingRounds===0&&v.persistedPayouts==='0'&&cp.id===e.markerId&&cp.generation===1&&cp.source==='test','checkpoint-evidence-mismatch');
 return {e,v,cp};
}
function compareCheckpointExceptQuiz(old,now){
 const strip=x=>({...x,collections:Object.fromEntries(Object.entries(x.collections).filter(([k])=>k!=='quiz_gates'))});
 ok(equal(strip(old),strip(now)),'non-quiz-checkpoint-changed');
}
function archiveNames(dir,names){
 for(const n of names)ok(exists(n),'archive-input-missing');
 for(const n of names)fs.renameSync(path.join(w,n),path.join(dir,n));
}
async function main(){
 r.rejectUnsafeHost();s.privatePath(w,true);
 const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
 const rev=git('rev-parse','HEAD');
 ok(process.versions.node==='24.24.0'&&process.stdout.isTTY&&!git('status','--porcelain','--untracked-files=all')&&!git('diff','--name-only',p.CANDIDATE,'HEAD','--','.',':(exclude)qa/**',':(exclude).github/**'),'runner-source-policy');
 const stage=process.argv[2];ok(['reconcile','checkpoint','activate'].includes(stage),'stage-invalid');
 const pw=fs.readFileSync(3,'utf8').replace(/\n$/,'');
 const t=p.prod,phase=stage==='reconcile'?'preflight':stage;
 const uri='mongodb://'+(stage==='reconcile'?t.reader:t.writer)+':'+encodeURIComponent(pw)+'@'+t.hosts.join(',')+'/'+t.db+'?authSource=admin&replicaSet='+t.set+'&tls=true';
 const user=p.validateUri(uri,phase);
 const client=new MongoClient(uri,{serverSelectionTimeoutMS:15000,maxPoolSize:2});
 let e;
 try{
  p.checkOptions(client.options,user);await client.connect();
  const db=await p.verifyIdentity(client,phase,user);
  const b0=load('B0'),base=json('apply.approval.json'),a=json('apply.result.json'),b=json('B0.restore.json');
  ok(a.phase==='apply'&&a.checked===221&&a.written===221&&a.remainingProjectedChanges===0&&a.candidate===p.CANDIDATE&&a.approvalSha256===p.hash(read('apply.approval.json'))&&base.b0ManifestSha256===b.manifestSha256&&base.b0EncryptedSha256===b.encryptedSha256,'apply-evidence-mismatch');
  const marker=await c.control(db);
  ok(marker?.id===base.markerId&&marker.phase==='paused'&&marker.generation===1&&marker.protocol===1,'paused-marker-required');
  await c.assertWriterFences(db,marker);
  ok(await db.collection('zoo_cutover').countDocuments()===33,'unexpected-fences');
  const live=await s.snapshot(db);
  s.compareCollections(b0,live,{allowMarker:true,changedUsers:true,allowQuizExpiry:true});
  r.verifyProjection(b0.users,live.users);
  const coins=verifyUsers(b0.users,live.users,{recovered:true});
  ok(coins.players===221&&coins.pendingRounds===0&&coins.persistedPayouts==='0'&&coins.balanceBefore==='327445178'&&coins.balanceAfter===coins.balanceBefore&&coins.pass===true,'coin-conservation-failed');
  await c.verifyEscrowReferences(db);
  ok(!exists('activate.result.json'),'activation-receipt-exists');
  if(stage==='reconcile'){
   const old=verifyCheckpointReceipt(),b1=load('B1'),failed=json('activate.approval.json'),br=json('B1.restore.json');
   ok(failed.phase==='activate'&&failed.markerId===marker.id&&failed.checkpointSha256===old.v.checkpointSha256&&failed.b1ManifestSha256===br.manifestSha256&&failed.b1EncryptedSha256===br.encryptedSha256&&read('runner.lock').length===0,'failed-activation-evidence');
   s.compareCollections(b1,live,{allowQuizExpiry:true});
   compareCheckpointExceptQuiz(old.cp,await c.checkpoint(db));
   s.compareCollections(live,await s.snapshot(db),{allowQuizExpiry:true});
   const dir=fs.mkdtempSync(path.join(w,'superseded-B1-'));
   archiveNames(dir,['B1','B1.enc','B1.restore.json','B1-checkpoint.json','checkpoint.approval.json','checkpoint.result.json','activate.approval.json','runner.lock']);
   fs.writeFileSync(path.join(w,'refresh-reference.json'),JSON.stringify({archive:path.basename(dir),markerId:marker.id}),{mode:0o600,flag:'wx'});
   console.log('KEO_RECONCILED_PAUSED_ARCHIVED');return;
  }
  ok(!exists('runner.lock'),'runner-locked');
  const ref=json('refresh-reference.json');
  ok(/^superseded-B1-[a-zA-Z0-9]+$/.test(ref.archive)&&ref.markerId===marker.id,'refresh-reference-invalid');
  const oldDir=path.join(w,ref.archive),oldReceipt=JSON.parse(s.readPrivate(path.join(oldDir,'B1.restore.json')));
  const oldB1=s.loadBackup(path.join(oldDir,'B1'),oldReceipt.manifestSha256,oldReceipt.encryptedSha256,path.join(oldDir,'B1.enc'));
  s.compareCollections(oldB1,live,{allowQuizExpiry:true});
  compareCheckpointExceptQuiz(JSON.parse(s.readPrivate(path.join(oldDir,'B1-checkpoint.json'))),await c.checkpoint(db));
  const now=Date.now();
  e={...base,phase,runnerRevision:rev,issuedAt:new Date(now).toISOString(),expiresAt:new Date(now+1800000).toISOString(),approvalRef:'Owner authorized refreshed B1 and controlled activation'};
  if(stage==='activate'){
   const {v,cp}=verifyCheckpointReceipt(),b1=load('B1'),br=json('B1.restore.json');
   s.compareCollections(b1,live);
   ok(equal(cp,await c.checkpoint(db)),'fresh-checkpoint-changed');
   Object.assign(e,{b1RestoreVerified:true,b1ManifestSha256:br.manifestSha256,b1EncryptedSha256:br.encryptedSha256,checkpointSha256:v.checkpointSha256,exactCandidateStartupPrepared:true});
  }
 }finally{await client.close();}
 p.requireApproval(e,{phase,revision:rev});
 const data=JSON.stringify(e,null,2);
 fs.writeFileSync(path.join(w,phase+'.approval.json'),data,{mode:0o600,flag:'wx'});
 console.log('COPY: APPROVE '+phase+' '+p.hash(data));
 const tty=fs.openSync('/dev/tty','r');
 const result=spawnSync(process.execPath,['qa/cutover/private-runner.cjs',phase,w],{env:{...process.env,KEO_PRIVATE_URI:uri},stdio:[tty,1,2]});
 fs.closeSync(tty);
 ok(result.status===0,'phase-blocked');
 const v=json(phase+'.result.json');
 ok(v.phase===phase&&v.approvalSha256===p.hash(data)&&v.candidate===p.CANDIDATE&&v.runnerRevision===rev&&v.pass===true&&v.balanceBefore==='327445178'&&v.balanceAfter===v.balanceBefore&&!exists('runner.lock'),'receipt-mismatch');
 if(stage==='activate')ok(v.markerId===e.markerId&&v.generation===2,'activation-receipt-invalid');
 console.log('KEO_'+phase.toUpperCase()+'_PASS');
}
if(require.main===module)main().catch(e=>{console.error('Refresh blocked:',/^[a-z0-9-]+$/.test(e.message)?e.message:e.name);process.exitCode=1;});
module.exports={compareCheckpointExceptQuiz};
