'use strict';

// QA-only BSON backup. No database writes; fail closed before any document read.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { isDeepStrictEqual: equal } = require('node:util');
const { createHash } = require('node:crypto');

const SHA = 'd99e850c62f19370808002e56fcad10ddd8cfc69';
const DB = 'test';
const USER = 'keo_zoo_preflight_ro';
const SET = 'atlas-11o4ze-shard-0';
const HOSTS = ['00', '01', '02'].map(n => 'ac-cnpnedi-shard-00-' + n + '.jckuhe6.mongodb.net:27017').sort();
const READ = new Set(['changeStream','collStats','dbHash','dbStats','find','killCursors','listCollections','listIndexes','planCacheRead','listSearchIndexes']);
const requireCheck = (ok, code) => { if (!ok) throw new Error(code); };
let stage = 'checkout';
let client, session;
const out = process.env.BACKUP_DIR;
const report = { schema: 1, candidate: SHA, source: 'Keo/test', mode: 'live-read-only-snapshot', checks: {}, collections: [] };

async function main() {
  const root = path.resolve(process.argv[2]);
  requireCheck(execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding:'utf8' }).trim() === SHA, 'candidate-sha');
  requireCheck(!execFileSync('git', ['-C', root, 'status', '--porcelain'], { encoding:'utf8' }).trim(), 'dirty-candidate');
  const { mongo: { MongoClient, BSON } } = require(path.join(root, 'node_modules/mongoose'));
  report.checks.checkout = true;
  stage = 'uri-policy';
  const uri = process.env.ZOO_MIGRATION_URI;
  requireCheck(process.env.ZOO_MIGRATION_DB === DB && typeof uri === 'string' && uri.startsWith('mongodb://'), 'explicit-standard-uri-required');
  client = new MongoClient(uri, { tls: true, tlsAllowInvalidCertificates: false,
    tlsAllowInvalidHostnames: false, serverSelectionTimeoutMS: 15000, connectTimeoutMS: 10000,
    maxPoolSize: 2, retryWrites: false, readPreference: 'primary' });
  const o = client.options;
  requireCheck(o.dbName === DB && o.credentials?.username === USER && o.credentials?.source === 'admin' &&
    o.replicaSet === SET && equal(o.hosts.map(String).sort(), HOSTS) && !o.directConnection &&
    o.tls === true && !o.tlsInsecure && !o.tlsAllowInvalidCertificates && !o.tlsAllowInvalidHostnames, 'uri-policy');
  // Reject custom trust/identity material; use normal system TLS trust only.
  requireCheck(!o.tlsCAFile && !o.tlsCertificateKeyFile && !o.ca && !o.cert && !o.key && !o.checkServerIdentity, 'custom-tls-material');
  report.checks.uriPolicy = true;
  stage = 'tls-connect';
  await client.connect();
  const admin = client.db('admin');
  stage = 'cluster-identity';
  const hello = await admin.command({ hello: 1 });
  requireCheck(hello.setName === SET && equal((hello.hosts ?? []).slice().sort(), HOSTS) &&
    HOSTS.includes(hello.primary) && !hello.msg, 'replica-identity');
  report.checks.tlsAndReplicaIdentity = true;
  stage = 'effective-privileges';
  const { authInfo: a } = await admin.command({ connectionStatus: 1, showPrivileges: true });
  requireCheck(a?.authenticatedUsers?.length === 1 && a.authenticatedUsers[0].user === USER &&
    a.authenticatedUsers[0].db === 'admin' && a.authenticatedUserRoles?.length === 1 &&
    a.authenticatedUserRoles[0].role === 'read' && a.authenticatedUserRoles[0].db === DB, 'principal-or-role');
  const privileges = a.authenticatedUserPrivileges;
  requireCheck(Array.isArray(privileges) && privileges.length > 0 && privileges.every(p =>
    p.resource?.db === DB && typeof p.resource.collection === 'string' &&
    Object.keys(p.resource).every(k => k === 'db' || k === 'collection') &&
    Array.isArray(p.actions) && p.actions.length && p.actions.every(v => READ.has(v))) &&
    privileges.some(p => p.resource.collection === '' && p.actions.includes('find')), 'effective-privileges');
  report.checks.readOnlyIdentity = true;

  const db = client.db(DB);
  const hash = value => createHash('sha256').update(value).digest('hex');
  const canonical = v => BSON.EJSON.stringify(v, { relaxed: false });
  const sorted = (a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  const maxBytes = 64 * 1024 * 1024;
  let bytes = 0;
  function write(name,data) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    bytes += buf.length;
    requireCheck(bytes <= maxBytes, 'backup-size-limit');
    fs.writeFileSync(path.join(out,name),buf,{mode:0o600,flag:'wx'});
  }
  async function metadata() {
    const collections = (await db.listCollections({}, {nameOnly:false,promoteValues:false}).toArray()).sort(sorted);
    const result = [];
    for (const info of collections) {
      requireCheck(info.type === 'collection' && /^[a-zA-Z0-9_-]+$/.test(info.name) &&
        !info.name.startsWith('system.'), 'unsupported-collection-type-or-name');
      const indexes = (await db.collection(info.name).listIndexes({promoteValues:false}).toArray()).sort(sorted);
      result.push({info,indexes});
    }
    return result;
  }
  stage = 'catalog-before';
  const before = await metadata();
  requireCheck(before.some(x => x.info.name === 'users'), 'users-collection-missing');
  const beganAt = new Date().toISOString();
  stage = 'snapshot';
  session = client.startSession({snapshot:true,causalConsistency:false});
  for (const {info,indexes} of before) {
    const collection = db.collection(info.name);
    const base = info.name;
    const file = base + '.bson';
    const fd = fs.openSync(path.join(out,file),'wx',0o600);
    let count = 0, size = 0;
    const digest = createHash('sha256');
    try {
      for await (const raw of collection.find({}, {session,raw:true,batchSize:25,maxTimeMS:60000}).sort({_id:1})) {
        requireCheck(Buffer.isBuffer(raw) && raw.length >= 5 && raw.readInt32LE(0) === raw.length &&
          raw[raw.length-1] === 0, 'invalid-raw-bson');
        bytes += raw.length;
        requireCheck(bytes <= maxBytes,'backup-size-limit');
        let offset=0;
        while(offset<raw.length) {
          const written=fs.writeSync(fd,raw,offset,raw.length-offset);
          requireCheck(written>0,'short-write');
          offset+=written;
        }
        digest.update(raw); size += raw.length; count++;
      }
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    const expectedCount = await collection.countDocuments({}, {session,maxTimeMS:60000});
    requireCheck(count === expectedCount, 'snapshot-count-mismatch');
    const sha256 = digest.digest('hex');
    requireCheck(hash(fs.readFileSync(path.join(out,file))) === sha256,'bson-file-hash-mismatch');
    const metadataFile = base + '.metadata.json';
    // MongoDB Database Tools-shaped metadata; exact catalog metadata is also
    // preserved separately below. Restore compatibility must be rehearsed.
    const metadataText = canonical({options:info.options ?? {},indexes,collectionName:base,type:'collection'})+'\n';
    write(metadataFile,metadataText);
    report.collections.push({name:base,count,bytes:size,sha256,metadataSha256:hash(metadataText),indexCount:indexes.length});
  }
  requireCheck(session.snapshotTime != null,'snapshot-time-missing');
  report.snapshotTime = BSON.EJSON.serialize(session.snapshotTime,{relaxed:false});
  await session.endSession(); session=undefined;
  stage='catalog-after';
  const after=await metadata();
  requireCheck(canonical(before)===canonical(after),'catalog-changed-during-backup');
  const catalog=canonical(before)+'\n';
  write('catalog.ejson',catalog);
  report.catalogSha256=hash(catalog);
  report.startedAt=beganAt;report.completedAt=new Date().toISOString();
  report.checks.snapshotCounts=true;report.checks.bsonChecksums=true;report.checks.catalogBeforeAfter=true;
  report.totalDocuments=report.collections.reduce((n,c)=>n+c.count,0);
  report.totalBsonBytes=report.collections.reduce((n,c)=>n+c.bytes,0);
  report.status='BACKUP_CREATED';
  write('manifest.json',JSON.stringify(report,null,2)+'\n');
}
(async()=>{
  try {
    await main();
    await client.close();client=undefined;
    console.log('Read-only snapshot backup: PASS');
    console.log('Backup collections: '+report.collections.length);
    console.log('Backup documents: '+report.totalDocuments);
    console.log('Backup BSON bytes: '+report.totalBsonBytes);
  } catch {
    console.error('Read-only snapshot backup: BLOCKED ('+stage+')');
    process.exitCode=1;
  } finally {
    try { await session?.endSession();await client?.close(); }
    catch { console.error('Backup connection cleanup failed.');process.exitCode=1; }
  }
})().catch(()=>{console.error('Backup runner failed.');process.exitCode=1;});
