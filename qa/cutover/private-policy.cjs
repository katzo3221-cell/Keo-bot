'use strict';
// Private runner policy. No credentials accepted in argv or evidence files.
// Only an explicitly authorized, trusted operator may invoke the production CLI.
const assert=require('node:assert/strict');
const {isDeepStrictEqual:equal}=require('node:util');
const {createHash}=require('node:crypto');
const CANDIDATE='d99e850c62f19370808002e56fcad10ddd8cfc69';
const LEGACY='edae20c97594b56671b1b0b0835e567246f64ac5';
const PHASES=['preflight','prepare','apply','recover','checkpoint','activate'];
const SHA=/^[a-f0-9]{64}$/;
const REV=/^[a-f0-9]{40}$/;
const hash=v=>createHash('sha256').update(v).digest('hex');
const requireOk=(v,code)=>assert.ok(v,code);
const prod=Object.freeze({db:'test',auth:'admin',set:'atlas-11o4ze-shard-0',
  hosts:['00','01','02'].map(n=>'ac-cnpnedi-shard-00-'+n+'.jckuhe6.mongodb.net:27017').sort(),
  reader:'keo_zoo_preflight_ro',writer:'keo_zoo_cutover_rw',tls:true});
const READ=new Set(['changeStream','collStats','dbHash','dbStats','find','killCursors','listCollections','listIndexes','planCacheRead','listSearchIndexes']);
const WRITE=new Set([...READ,'insert','update','remove','createCollection','createIndex','dropCollection','dropIndex','renameCollectionSameDB','convertToCapped','createSearchIndexes','dropSearchIndex','updateSearchIndex','cleanupStructuredEncryptionData','compactStructuredEncryptionData']);
function requireApproval(e,{phase,revision,now=Date.now()}){
  requireOk(PHASES.includes(phase)&&e?.phase===phase,'phase-mismatch');
  requireOk(e.candidate===CANDIDATE&&e.legacy===LEGACY&&REV.test(revision)&&e.runnerRevision===revision,'revision-mismatch');
  requireOk(e.target==='Keo/test'&&SHA.test(e.b0ManifestSha256),'target-or-b0-mismatch');
  const issued=Date.parse(e.issuedAt),expires=Date.parse(e.expiresAt);
  requireOk(Number.isFinite(issued)&&Number.isFinite(expires)&&issued<=now&&now<expires&&expires-issued<=3600000,'approval-expired-or-invalid');
  requireOk(typeof e.approvalRef==='string'&&e.approvalRef.trim()&&typeof e.isolationEvidence==='string'&&e.isolationEvidence.trim(),'evidence-reference-required');
  requireOk(e.oldServiceSuspended===true&&e.allRuntimeWritersExcluded===true&&e.legacyRestartPrevented===true,'writer-isolation-required');
  requireOk(e.b0RestoreVerified===true&&SHA.test(e.b0EncryptedSha256),'verified-b0-required');
  if(phase!=='preflight')requireOk(e.fullConservationAuditPassed===true&&SHA.test(e.auditB0ManifestSha256)&&e.auditB0ManifestSha256===e.b0ManifestSha256,'b0-audit-required');
  if(['apply','recover','checkpoint','activate'].includes(phase))requireOk(typeof e.markerId==='string'&&/^[a-f0-9-]{36}$/.test(e.markerId),'marker-required');
  if(phase==='activate')requireOk(e.b1RestoreVerified===true&&SHA.test(e.b1ManifestSha256)&&SHA.test(e.b1EncryptedSha256)&&SHA.test(e.checkpointSha256)&&e.exactCandidateStartupPrepared===true,'b1-or-startup-required');
  return e;
}
function validateUri(uri,phase,profile=prod){
  requireOk(typeof uri==='string'&&uri.startsWith('mongodb://')&&!/[\r\n]/.test(uri),'standard-uri-required');
  // Restrict URI options before constructing the driver; no custom trust,
  // proxies, replica routing overrides or user-controlled auth mechanism.
  const i=uri.indexOf('?');
  requireOk(i>0,'explicit-uri-options-required');
  const params=new URLSearchParams(uri.slice(i+1)),keys=new Set();
  const allowed=new Set(['authsource','replicaset','tls','ssl','retrywrites','w','readpreference','directconnection']);
  for(const [k,v] of params){
    const lower=k.toLowerCase();
    requireOk(allowed.has(lower)&&!keys.has(lower),'uri-option-refused');keys.add(lower);
    if(lower==='readpreference')requireOk(v==='primary','primary-required');
    if(lower==='w')requireOk(v==='majority','majority-required');
    if(lower==='directconnection')requireOk(v===(profile.tls?'false':'true'),'direct-connection-policy');
    if(lower==='tls'||lower==='ssl')requireOk(v===String(profile.tls),'tls-policy');
  }
  requireOk(!(keys.has('tls')&&keys.has('ssl')),'duplicate-tls-option');
  requireOk(keys.has('authsource')&&keys.has('replicaset'),'explicit-auth-and-replica-required');
  if(profile.tls)requireOk(keys.has('tls')||keys.has('ssl'),'explicit-tls-required');
  return phase==='preflight'?profile.reader:profile.writer;
}
function checkOptions(o,user,p=prod){
  requireOk(o.dbName===p.db&&o.credentials?.username===user&&o.credentials?.source===p.auth&&o.replicaSet===p.set&&equal(o.hosts.map(String).sort(),p.hosts)&&!!o.directConnection===!p.tls,'uri-target-or-principal');
  requireOk(!!o.tls===p.tls&&!o.tlsInsecure&&!o.tlsAllowInvalidCertificates&&!o.tlsAllowInvalidHostnames&&!o.tlsCAFile&&!o.tlsCertificateKeyFile&&!o.ca&&!o.cert&&!o.key&&!o.checkServerIdentity,'tls-options-refused');
}
async function verifyIdentity(client,phase,user,p=prod){
  const db=client.db(p.db),admin=client.db('admin');
  const hello=await admin.command({hello:1});
  requireOk(hello.setName===p.set&&equal((hello.hosts??[]).slice().sort(),p.hosts)&&p.hosts.includes(hello.primary)&&hello.isWritablePrimary===true&&!hello.msg,'replica-identity');
  const a=(await admin.command({connectionStatus:1,showPrivileges:true})).authInfo;
  const role=phase==='preflight'?'read':'readWrite',allow=phase==='preflight'?READ:WRITE;
  requireOk(equal(a.authenticatedUsers,[{user,db:p.auth}])&&equal(a.authenticatedUserRoles,[{role,db:p.db}]),'principal-role-mismatch');
  requireOk(Array.isArray(a.authenticatedUserPrivileges)&&a.authenticatedUserPrivileges.length>0&&a.authenticatedUserPrivileges.every(x=>x.resource?.db===p.db&&typeof x.resource.collection==='string'&&Object.keys(x.resource).every(k=>k==='db'||k==='collection')&&Array.isArray(x.actions)&&x.actions.length&&x.actions.every(v=>allow.has(v)))&&a.authenticatedUserPrivileges.some(x=>x.resource.collection===''&&x.actions.includes('find')),'effective-privileges-refused');
  return db;
}
module.exports={CANDIDATE,LEGACY,PHASES,prod,hash,requireOk,requireApproval,validateUri,checkOptions,verifyIdentity};
