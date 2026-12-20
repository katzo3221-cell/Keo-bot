'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {isDeepStrictEqual:equal}=require('node:util');
const {mongo:{BSON}}=require('mongoose');
const {hash,requireOk,CANDIDATE}=require('./private-policy.cjs');
const MAX=64*1024*1024;
const serialize=v=>BSON.EJSON.stringify(v,{relaxed:false});
function privatePath(p,directory=false){
  const s=fs.lstatSync(p);
  requireOk(!s.isSymbolicLink()&&(directory?s.isDirectory():s.isFile())&&(s.mode&0o077)===0,'private-path-required');
  if(typeof process.getuid==='function')requireOk(s.uid===process.getuid(),'private-owner-required');
  return s;
}
function readPrivate(p,max=MAX){
  const s=privatePath(p);
  requireOk(s.size<=max,'private-file-too-large');
  return fs.readFileSync(p);
}
function loadBackup(dir,manifestHash,encryptedHash,encryptedFile){
  privatePath(dir,true);
  const manifestRaw=readPrivate(path.join(dir,'manifest.json'));
  requireOk(hash(manifestRaw)===manifestHash,'backup-manifest-digest');
  requireOk(hash(readPrivate(encryptedFile,MAX+1024*1024))===encryptedHash,'encrypted-backup-digest');
  const m=JSON.parse(manifestRaw);
  requireOk(m.status==='BACKUP_CREATED'&&m.candidate===CANDIDATE&&m.source==='Keo/test'&&m.checks?.snapshotCounts&&m.checks?.bsonChecksums&&m.checks?.catalogBeforeAfter,'backup-manifest-policy');
  const cat=readPrivate(path.join(dir,'catalog.ejson'));
  requireOk(hash(cat)===m.catalogSha256,'backup-catalog-digest');
  const catalog=BSON.EJSON.parse(cat.toString(),{relaxed:false});
  const collections=new Map(),users=[],quizGates=[];let bytes=0;
  requireOk(Array.isArray(m.collections)&&Array.isArray(catalog)&&catalog.length===m.collections.length,'backup-catalog-shape');
  for(const c of m.collections){
    requireOk(typeof c.name==='string'&&/^[a-zA-Z0-9_-]+$/.test(c.name)&&!collections.has(c.name),'backup-collection-name');
    const raw=readPrivate(path.join(dir,c.name+'.bson'));
    const meta=readPrivate(path.join(dir,c.name+'.metadata.json'));
    bytes+=raw.length;requireOk(bytes<=MAX,'backup-size-limit');
    requireOk(raw.length===c.bytes&&hash(raw)===c.sha256&&hash(meta)===c.metadataSha256,'backup-collection-digest');
    let count=0;
    for(let i=0;i<raw.length;){
      requireOk(raw.length-i>=5,'truncated-bson');
      const n=raw.readInt32LE(i);requireOk(n>=5&&i+n<=raw.length,'invalid-bson');
      if(c.name==='quiz_gates')quizGates.push(Buffer.from(raw.subarray(i,i+n)));
      if(c.name==='users')users.push(BSON.deserialize(raw.subarray(i,i+n),{promoteValues:false}));
      count++;i+=n;
    }
    requireOk(count===c.count,'backup-collection-count');
    const entries=catalog.filter(x=>x.info?.name===c.name);
    requireOk(entries.length===1&&entries[0].indexes?.length===c.indexCount,'backup-catalog-entry');
    collections.set(c.name,{count,sha256:c.sha256,metadata:serialize(entries[0])});
  }
  requireOk(collections.has('users')&&bytes===m.totalBsonBytes&&[...collections.values()].reduce((n,c)=>n+c.count,0)===m.totalDocuments,'backup-total-mismatch');
  return {collections,users,quizGates};
}
async function snapshot(db){
  const sorted=(a,b)=>a.name<b.name?-1:a.name>b.name?1:0;
  async function metadata(){
    const items=(await db.listCollections({}, {nameOnly:false,promoteValues:false}).toArray()).sort(sorted);
    const out=[];
    for(const info of items){
      requireOk(info.type==='collection'&&/^[a-zA-Z0-9_-]+$/.test(info.name)&&!info.name.startsWith('system.'),'unsupported-collection');
      const indexes=(await db.collection(info.name).listIndexes({promoteValues:false}).toArray()).sort(sorted);
      out.push({info,indexes});
    }
    return out;
  }
  const serverTime=(await db.command({hello:1})).localTime;
  const first=await metadata(),collections=new Map(),users=[],quizGates=[];
  let bytes=0;
  const session=db.client.startSession({snapshot:true,causalConsistency:false});
  try{
    for(const item of first){
      const name=item.info.name,collection=db.collection(name),h=createHash('sha256');
      let count=0;
      for await(const raw of collection.find({}, {session,raw:true,batchSize:25,maxTimeMS:60000}).sort({_id:1})){
        requireOk(Buffer.isBuffer(raw)&&raw.length>=5&&raw.readInt32LE(0)===raw.length,'invalid-raw-bson');
        bytes+=raw.length;requireOk(bytes<=MAX,'snapshot-size-limit');
        h.update(raw);count++;
        if(name==='quiz_gates')quizGates.push(Buffer.from(raw));
        if(name==='users')users.push(BSON.deserialize(raw,{promoteValues:false}));
      }
      requireOk(count===await collection.countDocuments({}, {session,maxTimeMS:60000}),'snapshot-count-mismatch');
      collections.set(name,{count,sha256:h.digest('hex'),metadata:serialize(item)});
    }
    requireOk(session.snapshotTime!=null,'snapshot-time-missing');
  }finally{await session.endSession();}
  requireOk(serialize(first)===serialize(await metadata()),'snapshot-catalog-changed');
  return {collections,users,quizGates,serverTime};
}
function verifyQuizExpiry(before,after){
  const a=before.collections.get('quiz_gates'),b=after.collections.get('quiz_gates');
  requireOk(a&&b&&a.metadata===b.metadata,'quiz-metadata-changed');
  const indexes=BSON.EJSON.parse(a.metadata,{relaxed:false}).indexes;
  const idx=indexes.filter(i=>i.expireAfterSeconds!==undefined);
  requireOk(idx.length===1&&idx[0].name==='expiresAt_1'&&Object.keys(idx[0].key).length===1&&Number(idx[0].key.expiresAt)===1&&!idx[0].partialFilterExpression&&!idx[0].sparse,'unexpected-quiz-ttl');
  const ttl=Number(idx[0].expireAfterSeconds);
  requireOk(Number.isSafeInteger(ttl)&&ttl>=0&&after.serverTime instanceof Date&&Number.isFinite(+after.serverTime),'invalid-quiz-ttl-time');
  function rows(snapshot,entry){
    const raw=snapshot.quizGates;
    requireOk(Array.isArray(raw)&&raw.length===entry.count,'quiz-count-evidence');
    const h=createHash('sha256'),map=new Map();
    for(const row of raw){
      requireOk(Buffer.isBuffer(row),'quiz-bson-required');h.update(row);
      const d=BSON.deserialize(row,{promoteValues:false}),k=serialize(d._id);
      requireOk(d._id!=null&&!map.has(k),'quiz-id-invalid');map.set(k,{d,row});
    }
    requireOk(h.digest('hex')===entry.sha256,'quiz-hash-evidence');return map;
  }
  const old=rows(before,a),live=rows(after,b);
  for(const [k,v] of live){
    requireOk(old.has(k)&&old.get(k).row.equals(v.row),'quiz-new-or-modified');old.delete(k);
  }
  for(const {d} of old.values())requireOk(d.expiresAt instanceof Date&&Number.isFinite(+d.expiresAt)&&+d.expiresAt+ttl*1000<=+after.serverTime,'quiz-unexpired-missing');
  return old.size;
}
function compareCollections(before,after,{changedUsers=false,allowMarker=false,allowQuizExpiry=false}={}){
  requireOk(before.collections.size+(allowMarker?1:0)===after.collections.size,'collection-count-mismatch');
  if(allowMarker)requireOk(!before.collections.has('zoo_cutover')&&after.collections.has('zoo_cutover'),'marker-collection-mismatch');
  for(const [name,a] of before.collections){
    const b=after.collections.get(name);
    if(allowQuizExpiry&&name==='quiz_gates'&&b&&(a.count!==b.count||a.sha256!==b.sha256)){verifyQuizExpiry(before,after);continue;}
    requireOk(b&&a.count===b.count&&a.metadata===b.metadata,'collection-metadata-or-count-mismatch');
    if(!(changedUsers&&name==='users'))requireOk(a.sha256===b.sha256,'collection-data-mismatch');
  }
}
module.exports={privatePath,readPrivate,loadBackup,snapshot,compareCollections,verifyQuizExpiry};
