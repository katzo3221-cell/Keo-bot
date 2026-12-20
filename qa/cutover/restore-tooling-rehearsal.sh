#!/usr/bin/env bash
# Synthetic-only setup rehearsal. No production data, credentials or routes.
set +x
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"
[[ "$(node --version)" = v24.24.0 ]]
node -e "require('./qa/cutover/private-runner.cjs').rejectUnsafeHost({})"
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
mkdir -m 700 "$tmp/synthetic" "$tmp/compare"
node - "$tmp" <<'NODE'
const fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {mongo:{BSON}}=require('mongoose');
const {hash,CANDIDATE}=require('./qa/cutover/private-policy.cjs');
const {verify}=require('./qa/cutover/verify-restored-dump.cjs');
const {audit}=require('./qa/cutover/offline-b0-audit.cjs');
const {load}=require('./qa/cutover/coin-conservation.cjs');
const dir=process.argv[2],src=path.join(dir,'synthetic'),other=path.join(dir,'compare');
const put=(p,b)=>fs.writeFileSync(p,b,{mode:0o600,flag:'wx'});
const collections=[],catalog=[];
for(const [name,docs,indexes] of [
 ['users',[{_id:'synthetic-a',userId:'synthetic-a',balance:new BSON.Double(1000),zoo:{worm:7},minesRound:{id:'synthetic-round',payout:75}},{_id:'synthetic-b',userId:'synthetic-b',balance:new BSON.Long(2000),zoo:{worm:3}}],[{v:2,key:{_id:1},name:'_id_'},{v:2,key:{userId:1},name:'userId_1',unique:true}]],
 ['quiz_awards',[{_id:'synthetic-receipt',createdAt:new Date('2020-01-01T00:00:00Z')}],[{v:2,key:{_id:1},name:'_id_'}]]
]){
 const raw=Buffer.concat(docs.map(d=>BSON.serialize(d)));
 const meta=BSON.EJSON.stringify({options:{},indexes,collectionName:name,type:'collection'},{relaxed:false})+'\n';
 for(const base of [src,other]){put(path.join(base,name+'.bson'),raw);put(path.join(base,name+'.metadata.json'),meta);}
 collections.push({name,count:docs.length,bytes:raw.length,sha256:hash(raw),metadataSha256:hash(meta),indexCount:indexes.length});
 catalog.push({info:{name,type:'collection',options:{}},indexes});
}
const cat=BSON.EJSON.stringify(catalog,{relaxed:false})+'\n';
put(path.join(src,'catalog.ejson'),cat);
put(path.join(src,'manifest.json'),JSON.stringify({candidate:CANDIDATE,source:'Keo/test',status:'BACKUP_CREATED',checks:{snapshotCounts:true,bsonChecksums:true,catalogBeforeAfter:true},collections,catalogSha256:hash(cat),totalDocuments:3,totalBsonBytes:collections.reduce((s,c)=>s+c.bytes,0)}));
assert.equal(verify(src,other).documents,3);
assert.equal(audit({users:load(src),collections:new Map(collections.map(c=>[c.name,c]))}).animals,'10');
const wrong=load(src);wrong[0].zoo.unmapped_test=1;
assert.throws(()=>audit({users:wrong,collections:new Map()}));
const r0=path.join(dir,'R0');fs.mkdirSync(r0,{mode:0o700});
for(const name of fs.readdirSync(src))fs.copyFileSync(path.join(src,name),path.join(r0,name));
const enc=Buffer.from('synthetic-encrypted-backup');put(path.join(dir,'R0.enc'),enc);
const manifestSha256=hash(fs.readFileSync(path.join(r0,'manifest.json'))),encryptedSha256=hash(enc);
put(path.join(dir,'R0.restore.json'),Buffer.from(JSON.stringify({phase:'R0',manifestSha256,encryptedSha256,isolatedRestoreVerified:true,encryptionRoundtripVerified:true,cutoverBaseline:false})));
const auditOutput=execFileSync(process.execPath,['qa/cutover/offline-b0-audit.cjs',dir,'R0'],{encoding:'utf8'});
assert.match(auditOutput,/KEO_R0_AUDIT_PASS/);
console.log('KEO_R0_AUDIT_CLI_PASS');
console.log('KEO_B0_AUDIT_SYNTHETIC_PASS');
const file=path.join(other,'users.bson');
fs.writeFileSync(file,Buffer.concat([BSON.serialize({_id:'synthetic-a',balance:999}),BSON.serialize({_id:'synthetic-b',balance:2000})]));
assert.throws(()=>verify(src,other));
console.log('KEO_RESTORE_NEGATIVE_TEST_PASS');
NODE
bash qa/cutover/isolated-restore.sh "$tmp/synthetic" "$tmp"
if [[ -f "$HOME/keo-private/tools/encryption.cjs" ]]; then
  tool="$HOME/keo-private/tools/encryption.cjs"
  [[ "$(git hash-object "$tool")" = f99624503302309d1ced63fe6f43411d2b0defd2 ]]
  node - "$tool" <<'NODE'
const {transform}=require(process.argv[2]);
const assert=require('node:assert/strict'),{randomBytes}=require('node:crypto');
const key=randomBytes(32).toString('hex'),msg=Buffer.from('synthetic-private-backup');
const enc=transform('encrypt',msg,key);
assert.deepEqual(transform('decrypt',enc,key),msg);
assert.throws(()=>transform('decrypt',enc,key+'wrong'));
console.log('KEO_ENCRYPTION_TEST_PASS');
NODE
fi
echo 'KEO_CUTOVER_TOOLING_REHEARSAL_PASS'
