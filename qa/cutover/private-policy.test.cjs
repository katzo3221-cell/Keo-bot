'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {MongoClient}=require('mongoose').mongo;
const {prod,CANDIDATE,LEGACY,requireApproval,validateUri,checkOptions,verifyIdentity}=require('./private-policy.cjs');
const {rejectUnsafeHost}=require('./private-runner.cjs');
const rev='a'.repeat(40),sha='b'.repeat(64),now=Date.now();
function evidence(){return {phase:'prepare',candidate:CANDIDATE,legacy:LEGACY,runnerRevision:rev,target:'Keo/test',b0ManifestSha256:sha,b0EncryptedSha256:sha,auditB0ManifestSha256:sha,fullConservationAuditPassed:true,b0RestoreVerified:true,oldServiceSuspended:true,allRuntimeWritersExcluded:true,legacyRestartPrevented:true,approvalRef:'synthetic',isolationEvidence:'synthetic',issuedAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+60000).toISOString()};}
test('phase revision target and expiry bound approval',()=>{
 const e=evidence();assert.equal(requireApproval(e,{phase:'prepare',revision:rev,now}),e);
 for(const [k,v] of [['phase','apply'],['runnerRevision','c'.repeat(40)],['target','other'],['expiresAt',new Date(now-1).toISOString()],['allRuntimeWritersExcluded',false],['b0RestoreVerified',false],['auditB0ManifestSha256','a'.repeat(64)]]){
  assert.throws(()=>requireApproval({...e,[k]:v},{phase:'prepare',revision:rev,now}));
 }
});
test('production URI cannot override TLS, host, database or principal',()=>{
 const uri='mongodb://'+prod.writer+':synthetic@'+prod.hosts.join(',')+'/test?authSource=admin&replicaSet='+prod.set+'&tls=true';
 const user=validateUri(uri,'prepare');assert.equal(user,prod.writer);
 const c=new MongoClient(uri);checkOptions(c.options,user);
 for(const bad of [uri+'&tls=false',uri+'&tlsInsecure=true',uri+'&readPreference=secondary',uri+'&w=1',uri+'&directConnection=true',uri.replace('tls=true','tls=false')])assert.throws(()=>validateUri(bad,'prepare'));
 for(const bad of [uri.replace('/test?','/other?'),uri.replace(prod.writer,'synthetic-admin'),uri.replace(prod.hosts[0],'localhost:27017')])assert.throws(()=>checkOptions(new MongoClient(bad).options,user));
});
test('refuse hosted CI and inherited runtime credentials',()=>{
 rejectUnsafeHost({});
 for(const k of ['CI','GITHUB_ACTIONS','RENDER','NODE_OPTIONS','NODE_TLS_REJECT_UNAUTHORIZED','MONGO_URI','DISCORD_TOKEN'])assert.throws(()=>rejectUnsafeHost({[k]:'1'}));
});
test('effective role and privilege policy rejects wrong roles or wildcard resource',async()=>{
 const p=prod, user=p.writer;
 const authInfo={authenticatedUsers:[{user,db:p.auth}],authenticatedUserRoles:[{role:'readWrite',db:p.db}],authenticatedUserPrivileges:[{resource:{db:p.db,collection:''},actions:['find','insert','update']}]};
 const mock=a=>({db:()=>({command:async q=>q.hello?{setName:p.set,hosts:p.hosts,primary:p.hosts[0],isWritablePrimary:true}:{authInfo:a}})});
 await verifyIdentity(mock(authInfo),'prepare',user);
 await assert.rejects(verifyIdentity(mock({...authInfo,authenticatedUserRoles:[{role:'atlasAdmin',db:'admin'}]}),'prepare',user));
 await assert.rejects(verifyIdentity(mock({...authInfo,authenticatedUserPrivileges:[{resource:{db:'',collection:''},actions:['find']}]}),'prepare',user));
});
