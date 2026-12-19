'use strict';

// OFFLINE PREPARATION ONLY. This module never starts a process or connects
// to MongoDB. Passing it is not evidence authenticity or write authorization.
const candidate='d99e850c62f19370808002e56fcad10ddd8cfc69';
const legacy='edae20c97594b56671b1b0b0835e567246f64ac5';
const bridge='ebfa9288b0b69d56679e6c8a657bbb6092e5f4fa';
const service='srv-dbu20qsipgvc73afv2d0';
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const ref=x=>typeof x==='string'&&x.trim().length>0;
const id=x=>typeof x==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(x);
const steps=[
  ['preflight',['node','scripts/zoo-migrate.js']],
  ['prepare',['node','scripts/zoo-cutover.js','prepare']],
  ['apply',['node','scripts/zoo-migrate.js','--apply']],
  ['checkpoint',['node','scripts/zoo-cutover.js','checkpoint','B1-checkpoint.json']],
  ['activate',['node','scripts/zoo-cutover.js','activate','B1-checkpoint.json']]
];
const phaseNames=steps.map(([name])=>name);
const secretNames=['MONGO_URI','DISCORD_TOKEN','ZOO_ADMIN_URI','ZOO_MIGRATION_URI','ZOO_SOURCE_URI','ZOO_PREFLIGHT_REPORT_PASSPHRASE'];
function plan(e={},phase='preflight',env={}) {
  if(!phaseNames.includes(phase)) throw Error('unknown-phase');
  if(secretNames.some(k=>env[k])) throw Error('offline-planner-refuses-credentials');
  const blockers=[];
  const requireEvidence=(ok,label)=>{if(!ok)blockers.push(label);};
  requireEvidence(e.candidate===candidate&&e.legacy===legacy&&e.bridge===bridge,'pinned-revisions');
  requireEvidence(e.service===service&&e.autoDeploy==='off'&&ref(e.renderEvidence),'verified-render-protection');
  requireEvidence(e.source?.cluster==='Keo'&&e.source?.database==='test'&&ref(e.source?.identityEvidence),'verified-source-target');
  requireEvidence(e.inventory?.ownerSingleBotConfirmed===true&&e.inventory?.renderWorkspaceVerified===true&&e.inventory?.otherDatabaseWritersExcluded===true&&ref(e.inventory?.evidence),'writer-inventory');
  requireEvidence(e.initialHandover?.verified===true&&ref(e.initialHandover?.evidence),'initial-legacy-handover');
  requireEvidence(e.drain?.admissionClosed===true&&e.drain?.pending===0&&e.drain?.driverPending===0&&e.drain?.uncertain===0&&e.drain?.persistentRounds===0&&ref(e.drain?.evidence),'complete-drain-witness');
  requireEvidence(e.writers?.allStopped===true&&e.writers?.restartPrevented===true&&e.writers?.bridgeTicketSealed===true&&ref(e.writers?.evidence),'all-writers-isolated');
  requireEvidence(e.b0?.afterDrain===true&&e.b0?.restoreVerified===true&&digest(e.b0?.cipherSha256)&&digest(e.b0?.manifestSha256)&&ref(e.b0?.evidence),'fresh-final-B0');
  const n=phaseNames.indexOf(phase);
  if(n>=1) {
    requireEvidence(e.audit?.pass===true&&e.audit?.unresolved===0&&digest(e.audit?.b0ManifestSha256)&&e.audit.b0ManifestSha256===e.b0?.manifestSha256&&ref(e.audit?.evidence),'B0-conservation-audit');
    requireEvidence(e.runner?.isolated===true&&e.runner?.leastPrivilege===true&&ref(e.runner?.evidence),'authorized-admin-runner');
    requireEvidence(e.approval?.candidate===candidate&&e.approval?.phase===phase&&ref(e.approval?.reference),'separate-current-phase-approval');
  }
  if(n>=2) requireEvidence(id(e.marker?.id)&&e.marker?.phase==='paused'&&e.marker?.generation===1&&e.marker?.fences===32&&ref(e.marker?.evidence),'matching-paused-marker');
  if(n>=3) requireEvidence(e.migration?.pass===true&&e.migration?.replayWrites===0&&e.migration?.unresolved===0&&ref(e.migration?.evidence),'migration-conservation-and-idempotency');
  if(n>=4){
    requireEvidence(e.b1?.restoreVerified===true&&e.b1?.currentSourceMatch===true&&e.b1?.markerId===e.marker?.id&&e.b1?.generation===e.marker?.generation&&digest(e.b1?.checkpointSha256)&&digest(e.b1?.cipherSha256)&&ref(e.b1?.evidence),'verified-current-B1');
    requireEvidence(e.deployment?.exactCandidate===candidate&&e.deployment?.legacyRestartPrevented===true&&e.deployment?.runtimeVerified===true&&ref(e.deployment?.evidence),'safe-exact-candidate-startup');
  }
  return {mode:'offline-plan-only',phase,blockers,plan:steps.find(x=>x[0]===phase)[1],
    decision:blockers.length?'BLOCKED':'EVIDENCE_FIELDS_PRESENT_NOT_AUTHORIZATION'};
}
module.exports={plan,candidate,legacy,bridge,service};
if(require.main===module){
  try{
    const [phase,file,...extra]=process.argv.slice(2);
    if(extra.length||!phase||!file)throw Error('usage: node qa/cutover/plan.cjs PHASE EVIDENCE.json');
    const input=JSON.parse(require('node:fs').readFileSync(file,'utf8'));
    const result=plan(input,phase,process.env);
    console.log(JSON.stringify(result,null,2));
    process.exitCode=result.blockers.length?2:0;
  }catch{console.error('Offline cutover planning failed.');process.exitCode=1;}
}
