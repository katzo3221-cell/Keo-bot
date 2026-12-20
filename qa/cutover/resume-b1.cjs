'use strict';
const fs=require('node:fs'),path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
const p=require('./private-policy.cjs'),s=require('./private-snapshot.cjs'),r=require('./private-runner.cjs');
const {verifyUsers}=require('./coin-conservation.cjs');
const ok=p.requireOk,oldRev='c8a65bf838868552a936a9fe21ceab8d472422f1';
const w=path.join(process.env.HOME,'keo-private');
const read=n=>s.readPrivate(path.join(w,n)),json=n=>JSON.parse(read(n)),exists=n=>fs.existsSync(path.join(w,n));
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
function main(){
 r.rejectUnsafeHost();s.privatePath(w,true);
 ok(process.versions.node==='24.24.0'&&process.stdout.isTTY,'private-terminal-required');
 ok(!git('status','--porcelain','--untracked-files=all'),'dirty-runner-source');
 ok(!git('diff','--name-only',p.CANDIDATE,'HEAD','--','.',':(exclude)qa/**',':(exclude).github/**'),'candidate-source-drift');
 const rev=git('rev-parse','HEAD');
 const raw=read('apply.approval.json'),base=JSON.parse(raw),a=json('apply.result.json'),prep=json('prepare.result.json');
 ok(base.phase==='apply'&&a.phase==='apply'&&a.checked===221&&a.written===221&&a.remainingProjectedChanges===0&&a.runnerRevision===oldRev&&a.candidate===p.CANDIDATE&&a.approvalSha256===p.hash(raw)&&prep.phase==='prepare'&&prep.markerId===base.markerId&&prep.generation===1,'apply-evidence-mismatch');
 const b=json('B0.restore.json'),audit=json('B0.audit.json');
 ok(b.phase==='B0'&&b.isolatedRestoreVerified===true&&b.encryptionRoundtripVerified===true&&base.b0ManifestSha256===b.manifestSha256&&base.b0EncryptedSha256===b.encryptedSha256&&audit.fullConservationAuditPassed===true&&audit.auditB0ManifestSha256===b.manifestSha256&&audit.candidate===p.CANDIDATE,'backup-evidence-mismatch');
 const b0=s.loadBackup(path.join(w,'B0'),b.manifestSha256,b.encryptedSha256,path.join(w,'B0.enc'));
 r.validateBaseline(b0);
 const initial=verifyUsers(b0.users,b0.users);
 ok(initial.players===221&&initial.pendingRounds===0&&initial.persistedPayouts==='0','unexpected-payouts');
 for(const n of ['runner.lock','recover.result.json','checkpoint.result.json','checkpoint.approval.json','B1-checkpoint.json','B1','B1.enc','B1.restore.json','activate.result.json'])ok(!exists(n),'existing-phase-state');
 if(exists('recover.approval.json')){
  const e=json('recover.approval.json');
  ok(e.phase==='recover'&&e.markerId===base.markerId&&e.b0ManifestSha256===b.manifestSha256&&e.b0EncryptedSha256===b.encryptedSha256,'old-recovery-approval-mismatch');
  fs.renameSync(path.join(w,'recover.approval.json'),path.join(fs.mkdtempSync(path.join(w,'failed-recover-')),'recover.approval.json'));
 }
 const pw=fs.readFileSync(3,'utf8').replace(/\n$/,'');
 const t=p.prod,uri='mongodb://'+t.writer+':'+encodeURIComponent(pw)+'@'+t.hosts.join(',')+'/'+t.db+'?authSource=admin&replicaSet='+t.set+'&tls=true';
 p.validateUri(uri,'recover');
 for(const phase of ['recover','checkpoint']){
  const now=Date.now(),e={...base,phase,runnerRevision:rev,issuedAt:new Date(now).toISOString(),expiresAt:new Date(now+1800000).toISOString(),approvalRef:'Owner authorized payout recovery and B1 checkpoint with verified quiz TTL expiry'};
  p.requireApproval(e,{phase,revision:rev});
  const data=JSON.stringify(e,null,2);
  fs.writeFileSync(path.join(w,phase+'.approval.json'),data,{mode:0o600,flag:'wx'});
  console.log('COPY: APPROVE '+phase+' '+p.hash(data));
  const tty=fs.openSync('/dev/tty','r');
  const result=spawnSync(process.execPath,['qa/cutover/private-runner.cjs',phase,w],{env:{...process.env,KEO_PRIVATE_URI:uri},stdio:[tty,1,2]});
  fs.closeSync(tty);
  ok(result.status===0,'phase-blocked');
  const v=json(phase+'.result.json');
  ok(v.phase===phase&&v.runnerRevision===rev&&v.candidate===p.CANDIDATE&&v.approvalSha256===p.hash(data)&&v.players===221&&v.pass===true&&v.recovered===true&&v.pendingRounds===0&&v.persistedPayouts==='0'&&v.balanceBefore===initial.balanceBefore&&v.balanceAfter===initial.balanceBefore&&!exists('runner.lock'),'receipt-mismatch');
  if(phase==='recover')ok(v.credited===0&&v.already===0,'unexpected-credit');
  if(phase==='checkpoint')ok(p.hash(read('B1-checkpoint.json'))===v.checkpointSha256,'checkpoint-digest-mismatch');
  console.log('KEO_'+phase.toUpperCase()+'_PASS');
 }
}
try{main();}catch(e){console.error('B1 preparation blocked:',/^[a-z0-9-]+$/.test(e.message)?e.message:e.name);process.exitCode=1;}
