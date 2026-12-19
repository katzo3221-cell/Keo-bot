'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {plan,candidate,legacy,bridge,service}=require('./plan.cjs');
const h='a'.repeat(64),j='b'.repeat(64),marker='12345678-1234-1234-1234-123456789abc';
function evidence(phase){return {candidate,legacy,bridge,service,autoDeploy:'off',renderEvidence:'synthetic-render',source:{cluster:'Keo',database:'test',identityEvidence:'synthetic-identity'},
  inventory:{ownerSingleBotConfirmed:true,renderWorkspaceVerified:true,otherDatabaseWritersExcluded:true,evidence:'synthetic-inventory'},
  initialHandover:{verified:true,evidence:'synthetic-handover'},drain:{admissionClosed:true,pending:0,driverPending:0,uncertain:0,persistentRounds:0,evidence:'synthetic-drain'},
  writers:{allStopped:true,restartPrevented:true,bridgeTicketSealed:true,evidence:'synthetic-stop'},b0:{afterDrain:true,restoreVerified:true,cipherSha256:h,manifestSha256:j,evidence:'synthetic-B0'},
  audit:{pass:true,unresolved:0,b0ManifestSha256:j,evidence:'synthetic-audit'},runner:{isolated:true,leastPrivilege:true,evidence:'synthetic-runner'},
  approval:{candidate,phase,reference:'synthetic-not-real-approval'},marker:{id:marker,phase:'paused',generation:1,fences:32,evidence:'synthetic-marker'},
  migration:{pass:true,replayWrites:0,unresolved:0,evidence:'synthetic-migration'},b1:{restoreVerified:true,currentSourceMatch:true,markerId:marker,generation:1,checkpointSha256:h,cipherSha256:j,evidence:'synthetic-B1'},
  deployment:{exactCandidate:candidate,legacyRestartPrevented:true,runtimeVerified:true,evidence:'synthetic-deploy'}}}
test('blank evidence fails closed even for preflight',()=>assert.equal(plan().decision,'BLOCKED'));
test('no credentials or unknown phase accepted',()=>{
  for(const k of ['MONGO_URI','ZOO_ADMIN_URI','ZOO_MIGRATION_URI','DISCORD_TOKEN','ZOO_SOURCE_URI'])assert.throws(()=>plan({},'prepare',{[k]:'synthetic'}),/refuses-credentials/);
  assert.throws(()=>plan({},'deploy'),/unknown-phase/);
});
test('handover cannot be inferred from zero counts',()=>{
  const e=evidence('prepare');e.initialHandover.verified=false;
  assert.ok(plan(e,'prepare').blockers.includes('initial-legacy-handover'));
});
test('pending, uncertain, persisted rounds and restart risk each block',()=>{
  for(const k of ['pending','driverPending','uncertain','persistentRounds']){
    const e=evidence('prepare');e.drain[k]=1;assert.ok(plan(e,'prepare').blockers.includes('complete-drain-witness'));
  }
  const e=evidence('prepare');e.writers.restartPrevented=false;assert.ok(plan(e,'prepare').blockers.includes('all-writers-isolated'));
});
test('old live backup or mismatched audit cannot authorize prepare',()=>{
  const e=evidence('prepare');e.b0.afterDrain=false;e.audit.b0ManifestSha256=h;
  const b=plan(e,'prepare').blockers;assert.ok(b.includes('fresh-final-B0'));assert.ok(b.includes('B0-conservation-audit'));
});
test('write phases cannot reuse previous phase approval',()=>{
  const e=evidence('prepare');assert.ok(plan(e,'apply').blockers.includes('separate-current-phase-approval'));
});
test('apply requires matching paused marker and 32 fences',()=>{
  const e=evidence('apply');e.marker.phase='active';e.marker.fences=31;
  assert.ok(plan(e,'apply').blockers.includes('matching-paused-marker'));
});
test('activation rejects stale restored checkpoint and old restart possibility',()=>{
  const e=evidence('activate');e.b1.generation=2;e.deployment.legacyRestartPrevented=false;
  const b=plan(e,'activate').blockers;assert.ok(b.includes('verified-current-B1'));assert.ok(b.includes('safe-exact-candidate-startup'));
});
test('complete synthetic inputs yield commands only, never an execution result',()=>{
  for(const phase of ['preflight','prepare','apply','checkpoint','activate']){
    const r=plan(evidence(phase),phase);assert.equal(r.decision,'EVIDENCE_FIELDS_PRESENT_NOT_AUTHORIZATION');assert.equal(r.mode,'offline-plan-only');assert.equal(r.plan[0],'node');assert.equal(r.blockers.length,0);
  }
  assert.deepEqual(plan(evidence('activate'),'activate').plan,['node','scripts/zoo-cutover.js','activate','B1-checkpoint.json']);
});

test('owner sole-bot confirmation is not proof of other writer exclusion or clean seal',()=>{
  const e=evidence('prepare');e.inventory.otherDatabaseWritersExcluded=false;e.writers.bridgeTicketSealed=false;
  const b=plan(e,'prepare').blockers;assert.ok(b.includes('writer-inventory'));assert.ok(b.includes('all-writers-isolated'));
});
