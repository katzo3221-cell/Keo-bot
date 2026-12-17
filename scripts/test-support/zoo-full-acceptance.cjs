'use strict';
// The measured Python controller never emits PASSED. This independent post-run
// evaluator shares the existing strict validation and adds full-mode evidence.
const {createHash}=require('node:crypto');
const {acceptance,validCommands,faultNames}=require('./zoo-acceptance.cjs');
const {hash}=require('./zoo-replay-evidence.cjs');
const {validExitEvidence}=require('./zoo-exit-evidence.cjs');
const defaults={idle:300,normal:600,sustained:1800,drain:600};
const seed='keo-zoo-perf-v1';
const commands={
  hunt:[35,['khunt'],'hunt'],zoo:[15,['kzoo','kcollection']],gear:[10,['kinv','kequip 011']],
  account:[10,['kbal','kprofile']],battle:[20,['kbattle solo easy'],'battle-pve'],
  animal:[5,['kanimal ant']],team:[5,['kteam','kformation','kteam set ant bee snail']]
};
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const positive=x=>integer(x)&&x>0;
const finite=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0;
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const identity=j=>({id:j.id,actor:j.actor,content:j.content});
const accepted=r=>r?.status==='accepted'&&finite(r.firstMs)&&r.completed===true&&!r.error;
function validApproval(a,commit,rate) {
  return obj(a)&&a.schema===1&&a.authorized===true&&a.purpose==='zoo-v2-full-duration-local'&&
    sha(commit)&&a.commit===commit&&a.harnessCommit===commit&&obj(a.phases)&&
    Object.keys(a.phases).length===4&&Object.entries(defaults).every(([k,v])=>a.phases[k]===v)&&
    a.players===192&&a.normalRate===.5&&finite(rate)&&rate>=4&&rate<=5&&a.rate===rate&&
    a.seed===seed&&a.faults===true&&typeof a.approvalRef==='string'&&a.approvalRef.trim().length>0;
}
function expectedSchedule(rate, profile={players:192,normal:600,normalRate:.5,sustained:1800}) {
  if(!finite(rate)||rate<4||rate>5)throw Error('Invalid rate');
  let state=createHash('sha256').update(seed).digest().readUInt32LE(),sequence=0;
  const rand=()=>((state=(Math.imul(1664525,state)+1013904223)>>>0)/2**32);
  const roster=i=>'910000000000'+String(i).padStart(7,'0');
  const stream=createHash('sha256'),phases={},normalIds=new Set(),battleIds=new Set(),jobs=new Map();
  const request=(kind,actor)=>{
    const [,variants,permanent]=commands[kind];
    const id='perf-'+String(++sequence).padStart(7,'0'),content=variants[Math.floor(rand()*variants.length)];
    const operation=permanent??(content.startsWith('kequip ')?'equip':content.startsWith('kteam set ')?'battle-team':null);
    const job={id,actor:actor??roster(sequence%Math.max(profile.players-24,1)),kind,content,operation};
    stream.update(JSON.stringify([id,job.actor,kind,content,operation])+'\n');
    return job;
  };
  const record=(name,job)=>{
    jobs.set(job.id,{...job,phase:name});
    (phases[name]??={})[job.kind]=(phases[name][job.kind]??0)+1;
    if(job.operation)normalIds.add('zoo:'+job.id);
    if(job.kind==='battle')battleIds.add(job.id);
    return job;
  };
  const cold=record('cold',request('battle'));
  for(const [name,n] of [['normal',Math.floor(profile.normal*profile.normalRate)],['sustained',Math.floor(profile.sustained*rate)]]){
    for(let i=0;i<n;i++){
      rand(); // scheduling jitter consumes the same PRNG draw as both controllers
      let roll=rand()*100;
      const kind=Object.keys(commands).find(k=>(roll-=commands[k][0])<0)??'hunt';
      record(name,request(kind));
    }
  }
  const burst=['hunt','battle','battle','zoo','gear','account'];
  for(let i=0;i<24;i++)record('burst',request(burst[i%6],roster(profile.players-24+i)));
  const normalDigest=stream.copy().digest('hex');
  const timeout=request('hunt'),retry=request('hunt'),uncertain=request('hunt');
  return {phases,normalIds,battleIds,jobs,cold,timeout,retry,uncertain,normalDigest,digest:stream.digest('hex')};
}
function validInput(input) {
  return Array.isArray(input)&&input.length===3&&[0,1,null].includes(input[0])&&positive(input[1])&&
    Array.isArray(input[2])&&input[2].length===2&&input[2].every(team=>Array.isArray(team)&&team.length>=1&&team.length<=3&&
      team.every(u=>Array.isArray(u)&&u.length===3&&typeof u[0]==='string'&&/^[a-z][a-z0-9-]*$/.test(u[0])&&integer(u[1])&&positive(u[2])&&u[1]<=u[2]));
}
function validRenderProof(r) {
  const e=r?.renderEvidence;
  return accepted(r)&&positive(r.pngBytes)&&digest(r.pngDigest)&&obj(e)&&validInput(e.input)&&
    digest(e.outcomeDigest)&&e.inputDigest===hash(e.input);
}
function validReplayEvidence(r, expectedCold, expectedUncertain) {
  const f=r?.faults;
  if(!obj(f)||!obj(f.replayJob)||!obj(f.uncertainJob))return false;
  const cold=identity(f.replayJob),uncertain=identity(f.uncertainJob);
  if(expectedCold&&!same(cold,identity(expectedCold))||expectedUncertain&&!same(uncertain,identity(expectedUncertain)))return false;
  if(!/^perf-\d{7}$/.test(cold.id)||!/^perf-\d{7}$/.test(uncertain.id)||cold.id===uncertain.id||
    typeof cold.actor!=='string'||typeof uncertain.actor!=='string'||cold.content!=='kbattle solo easy'||uncertain.content!=='khunt')return false;
  const first=f.originalReplay,after=f.repeatedAfterRestart;
  if(!validRenderProof(first)||!validRenderProof(after)||!same(first,r.firstBattle)||
     !same(first.commandIdentity,cold)||!same(after.commandIdentity,cold)||
     !same(first.renderEvidence,after.renderEvidence)||first.pngDigest!==after.pngDigest||first.pngBytes!==after.pngBytes||
     !accepted(f.uncertain)||!accepted(f.uncertainReplay)||!same(f.uncertain.commandIdentity,uncertain)||
     !same(f.uncertainReplay.commandIdentity,uncertain))return false;
  const rows=r.integrity?.proofReceipts;
  if(!Array.isArray(rows)||rows.length!==2)return false;
  const battle=rows.find(x=>x?.id==='zoo:'+cold.id),hunt=rows.find(x=>x?.id==='zoo:'+uncertain.id);
  return battle?.kind==='battle-pve'&&battle.actor===cold.actor&&digest(battle.resultDigest)&&
    same(battle.input,first.renderEvidence.input)&&battle.inputDigest===first.renderEvidence.inputDigest&&
    battle.outcomeDigest===first.renderEvidence.outcomeDigest&&hunt?.kind==='hunt'&&hunt.actor===uncertain.actor&&digest(hunt.resultDigest);
}
function validKinds(r,expected) {
  for(const [name,kinds] of Object.entries(expected.phases)){
    const phase=r.phases?.[name],byKind=phase?.byKind;
    if(!obj(byKind)||Object.keys(byKind).length!==Object.keys(kinds).length)return false;
    for(const [kind,n] of Object.entries(kinds)){
      const c=byKind[kind];
      if(!validCommands(c,n)||c.battlePngs!==(kind==='battle'?c.accepted:0))return false;
    }
    for(const key of ['attempted','accepted','rejected','completed','responded','missing','failed','generatorOverload','cooldowns','unrespondedCooldowns','playerBusy','battlePngs','battleTextFallbacks']){
      if(Object.values(byKind).reduce((n,c)=>n+c[key],0)!==phase.commands?.[key])return false;
    }
  }
  return true;
}
function validPngs(r,expected) {
  const rows=r.pngEvidence, count=['cold','normal','sustained','burst'].reduce((n,k)=>n+(r.phases?.[k]?.commands?.battlePngs??0),0);
  if(!Array.isArray(rows)||!positive(count)||rows.length!==count||r.normalRenderDigestCount!==count||r.renderDigestCount!==count)return false;
  const seen=new Set();
  for(const row of rows){
    if(!Array.isArray(row)||row.length!==2||!expected.battleIds.has(row[0])||seen.has(row[0])||!digest(row[1]))return false;
    seen.add(row[0]);
  }
  const sorted=[...rows].sort(([a],[b])=>a.localeCompare(b));
  return same(rows,sorted)&&r.normalRenderDigest===hash(rows)&&r.renderDigest===r.normalRenderDigest&&
    rows.some(([id,d])=>id===expected.cold.id&&d===r.firstBattle?.pngDigest)&&
    r.latest?.renders?.requested===count&&r.latest.renders.png===count&&r.latest.renders.fallback===0&&r.latest.renders.maxActive===1;
}
// Each unique normal dispatch is independently bound to the seeded schedule.
// In this revision every accepted permanent command goes through transact(),
// even a same-team/no-change write; replay reuses that original receipt.
// Read-only commands and rejected cooldowns have no new receipt requirement.
function validOperationLedger(r,expected){
  const rows=r.commandEvidence,actual=r.integrity?.receiptIdentities;
  if(!Array.isArray(rows)||rows.length!==expected.jobs.size||!Array.isArray(actual))return false;
  const seen=new Set(),required=new Map(),counts={},pngs=new Set();
  for(const row of rows){
    if(!Array.isArray(row)||row.length!==9)return false;
    const [phase,id,actor,kind,op,status,completed,responded,png]=row,j=expected.jobs.get(id);
    if(!j||seen.has(id)||phase!==j.phase||actor!==j.actor||kind!==j.kind||op!==j.operation||
      typeof status!=='string'||!status||['failed','generator-overload'].includes(status)||completed!==true||
      typeof responded!=='boolean'||typeof png!=='boolean'||(!responded&&status!=='cooldown')||
      (status==='accepted'&&!responded)||png!==(kind==='battle'&&status==='accepted'))return false;
    seen.add(id);
    const c=(counts[phase]??={})[kind]??=((counts[phase]??={})[kind]={attempted:0,accepted:0,rejected:0,responded:0,battlePngs:0,unrespondedCooldowns:0,cooldowns:0,playerBusy:0});
    c.attempted++;c[status==='accepted'?'accepted':'rejected']++;c.responded+=Number(responded);c.battlePngs+=Number(png);
    c.unrespondedCooldowns+=Number(!responded&&status==='cooldown');c.cooldowns+=Number(status.includes('cooldown'));c.playerBusy+=Number(status==='player-busy');
    if(png)pngs.add(id);
    if(op&&status==='accepted')required.set('zoo:'+id,[actor,op]);
  }
  for(const [phase,kinds] of Object.entries(counts))for(const [kind,c] of Object.entries(kinds))
    if(Object.entries(c).some(([key,n])=>r.phases?.[phase]?.byKind?.[kind]?.[key]!==n))return false;
  if(!Array.isArray(r.pngEvidence)||r.pngEvidence.length!==pngs.size||!r.pngEvidence.every(row=>pngs.has(row[0])))return false;
  const normalCount=required.size;
  if(!accepted(r.faults?.retry)||!accepted(r.faults?.uncertain)||!accepted(r.faults?.uncertainReplay))return false;
  for(const j of [expected.retry,expected.uncertain])required.set('zoo:'+j.id,[j.actor,j.operation]);
  // Timeout must not have committed. Attachment, Canvas and restart probes
  // reuse the cold ID; they may not create extra settlements.
  const a=r.integrity;
  if(actual.length!==required.size||a.receipts!==required.size||r.expectedReceipts!==required.size||
     a.expectedReceipts!==required.size||a.matchedReceipts!==required.size||
     r.normalExpectedReceipts!==normalCount||a.normalReceipts!==normalCount)return false;
  for(const row of actual){
    if(!Array.isArray(row)||row.length!==3||!same(required.get(row[0]),row.slice(1)))return false;
    required.delete(row[0]);
  }
  return required.size===0;
}
function validTimeline(r){
  const names=['fixture','cold','idle','normal','sustained','burst','drain','faults','shutdown','audit'];
  let previous=0;
  for(const name of names){
    const p=r.phases?.[name];
    if(!p||!finite(p.startedMonotonic)||!finite(p.endedMonotonic)||p.startedMonotonic<previous||
       p.endedMonotonic<=p.startedMonotonic||!finite(p.seconds)||Math.abs(p.endedMonotonic-p.startedMonotonic-p.seconds)>1e-6)return false;
    previous=p.endedMonotonic;
  }
  const f=r.faults,phase=r.phases.faults,t=f?.postFaultDrainTimeline;
  return obj(t)&&finite(t.startedMonotonic)&&finite(t.endedMonotonic)&&finite(f.postFaultDrainSeconds)&&
    phase.startedMonotonic<=t.startedMonotonic&&t.startedMonotonic<t.endedMonotonic&&t.endedMonotonic<=phase.endedMonotonic&&
    t.endedMonotonic-t.startedMonotonic>=125&&Math.abs(f.postFaultDrainSeconds-(t.endedMonotonic-t.startedMonotonic))<=1e-6&&
    integer(t.cpuStartUsec)&&integer(t.cpuEndUsec)&&phase.cpuStartUsec<=t.cpuStartUsec&&t.cpuStartUsec<=t.cpuEndUsec&&t.cpuEndUsec<=phase.cpuEndUsec&&
    (t.cpuEndUsec-t.cpuStartUsec)/(1e6*(t.endedMonotonic-t.startedMonotonic))<=.15;
}
function validColdLatency(r){
  const c=r.phases?.cold?.commands,b=r.firstBattle;
  return c?.attempted===1&&accepted(b)&&finite(b.wallMs)&&finite(b.latencyMs)&&b.firstMs<=b.latencyMs&&b.latencyMs<=b.wallMs&&
    b.wallMs<2000&&['p50Ms','p95Ms','p99Ms'].every(k=>finite(c[k])&&c[k]<2000&&Math.abs(c[k]-b.wallMs)<=.005001);
}
function validFaults(r) {
  const f=r.faults;
  if(!obj(f)||!faultNames.every(k=>f.checks?.[k]===true)||f.shutdown!==true)return false;
  const fallback=x=>accepted(x)&&x.pngBytes===0;
  const before=f.beforeFaults,after=f.beforeRestart,restart=f.afterRestart,drain=f.postFaultDrain;
  const normal=r.latest?.renders?.png;
  const drained=x=>x?.activePlayers===0&&x.collectors===0&&x.unhandled===0&&x.pool?.inFlight===0&&x.pool?.checkedOut===0;
  const uncertainBefore=before?.pool?.uncertainCommitFailures??0,uncertainAfter=after?.pool?.uncertainCommitFailures;
  return fallback(f.attachment)&&fallback(f.canvas)&&f.disconnect?.status==='database-unavailable'&&finite(f.disconnect.firstMs)&&
    f.timeout?.status==='maintenance'&&finite(f.timeout.firstMs)&&accepted(f.retry)&&
    integer(before?.transactions?.retries)&&integer(after?.transactions?.retries)&&after.transactions.retries>before.transactions.retries&&
    integer(uncertainBefore)&&integer(uncertainAfter)&&uncertainAfter>uncertainBefore&&
    positive(normal)&&after?.renders?.requested===normal+2&&after.renders.png===normal+1&&after.renders.fallback===1&&
    after.renders.maxActive===1&&same(after.renders.causes,{'canvas-draw':1})&&
    restart?.renders?.requested===1&&restart.renders.png===1&&restart.renders.fallback===0&&restart.renders.maxActive===1&&
    restart.unhandled===0&&finite(f.postFaultDrainSeconds)&&f.postFaultDrainSeconds>=125&&
    drained(drain)&&drained(r.phases?.drain?.application)&&
    drain.renders?.png===1&&drain.renders.fallback===0;
}
function fullAcceptance(report,{approval,approvalDigest,expectedCommit,exitCode,exitEvidence,reportDigest}={}) {
  const failed=[];
  const add=(ok,code)=>{if(!ok)failed.push(code);};
  try{
    const r=obj(report)?report:{};
    const rate=approval?.rate;
    const cfg={kernel:true,rate,normalRate:.5,phases:defaults,faults:true};
    const base=acceptance(r,cfg);
    add(validExitEvidence(r,exitEvidence,{reportDigest,exitCode}),'post-exit-kernel-evidence');
    failed.push(...base.failed.filter(code=>code!=='full-controller-external-validation-required'));
    add(r.controller==='python-stdlib-full-acceptance'&&r.mode==='kernel'&&r.measurementComplete===true&&exitCode===0&&
      r.acceptance?.decision==='NOT ACCEPTED'&&same(r.acceptance?.failed,['external-validation-required']),'full-mode-not-completed');
    add(validApproval(approval,expectedCommit,rate)&&digest(approvalDigest)&&r.approval?.sha256===approvalDigest&&
      r.approval?.approvalRef===approval?.approvalRef&&r.commit===expectedCommit&&r.harnessCommit===expectedCommit,'approval-revision');
    add(r.seed===seed&&r.qualification?.decision==='PASS'&&Array.isArray(r.qualification.failures)&&r.qualification.failures.length===0,'qualification-evidence');
    const sustained=r.phases?.sustained;
    // Reconciliation tolerance must never permit a reported value just below
    // the limit when the actual kernel counter delta reaches it.
    add(integer(sustained?.cpuStartUsec)&&integer(sustained?.cpuEndUsec)&&finite(sustained?.seconds)&&sustained.seconds>0&&
      sustained.cpuEndUsec>=sustained.cpuStartUsec&&
      (sustained.cpuEndUsec-sustained.cpuStartUsec)/(sustained.seconds*1e6)<.06,'exact-sustained-cpu');
    add(positive(sustained?.commands?.attempted)&&finite(sustained?.seconds)&&sustained.seconds>0&&
      sustained.commands.attempted/sustained.seconds>=4&&sustained.commands.attempted/sustained.seconds<=5,'actual-sustained-rate');
    add(same(r.botRuntime,{env:{MALLOC_ARENA_MAX:'2'},args:['--max-old-space-size=128','--max-semi-space-size=2']}),'runtime-settings');
    const expected=expectedSchedule(rate);
    add(r.normalScheduleDigest===expected.normalDigest&&r.scheduleDigest===expected.digest&&validKinds(r,expected),'schedule-evidence');
    add(validPngs(r,expected),'native-png-evidence');
    add(validReplayEvidence(r,expected.cold,expected.uncertain),'explicit-replay-evidence');
    add(validFaults(r),'fault-evidence');
    add(validTimeline(r),'post-fault-timeline');
    add(validColdLatency(r),'cold-response-p95');
    add(validOperationLedger(r,expected),'operation-receipt-reconciliation');
    const a=r.integrity;
    const pngCount=r.normalRenderDigestCount;
    add(r.normalScheduledOperations===expected.normalIds.size&&r.scheduledOperations===expected.normalIds.size+3&&
      positive(r.normalExpectedReceipts)&&r.normalExpectedReceipts<=r.normalScheduledOperations&&
      a?.normalReceipts===r.normalExpectedReceipts&&digest(a?.normalLedgerDigest)&&
      r.expectedReceipts===r.normalExpectedReceipts+2&&a?.receipts===r.expectedReceipts&&
      a?.battles===pngCount&&a?.matchedReceipts===a?.receipts,'full-ledger-reconciliation');
    add(r.manualAcceptance?.trading==='SKIPPED'&&r.manualAcceptance?.quiz==='SKIPPED','manual-acceptance-scope');
  }catch(error){failed.push('malformed-full-evidence');}
  return {decision:failed.length?'NOT ACCEPTED':'PASSED',failed:[...new Set(failed)],
    ...(validExitEvidence(report,exitEvidence,{reportDigest,exitCode})?{exactPeakThroughExitBytes:exitEvidence.finalPeakBytes}:{})};
}
module.exports={fullAcceptance,validApproval,expectedSchedule,validReplayEvidence,validPngs,validFaults,validTimeline,validColdLatency,validOperationLedger};
