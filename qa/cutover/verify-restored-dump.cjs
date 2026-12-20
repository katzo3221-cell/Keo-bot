'use strict';
// No MongoDB network connection or credentials: compare backup files to a
// dump taken from an isolated restore. BSON docs are compared byte-for-byte
// by typed _id; logical restore may assign new collection UUIDs.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {mongo:{BSON}}=require('mongoose');
const {hash,CANDIDATE}=require('./private-policy.cjs');
const {readPrivate,privatePath}=require('./private-snapshot.cjs');
const MAX=64*1024*1024;
const check=(v,why)=>assert.ok(v,why);
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const typed=v=>JSON.stringify(canonical(BSON.EJSON.serialize(v,{relaxed:false})));
function rows(raw){
  const docs=new Map();
  for(let off=0;off<raw.length;){
    check(raw.length-off>=5,'truncated-bson');
    const n=raw.readInt32LE(off);
    check(n>=5&&off+n<=raw.length&&raw[off+n-1]===0,'invalid-bson-length');
    const b=raw.subarray(off,off+n);
    const doc=BSON.deserialize(b,{promoteValues:false});
    check(doc._id!==undefined,'missing-id');
    const id=BSON.EJSON.stringify(doc._id,{relaxed:false});
    check(!docs.has(id),'duplicate-id');
    docs.set(id,hash(b));off+=n;
  }
  return docs;
}
function indexes(meta){
  return (meta.indexes??[]).map(({ns,key,...rest})=>({key:Object.entries(key),...rest})).sort((a,b)=>a.name.localeCompare(b.name));
}
function verify(source,restored){
  privatePath(source,true);privatePath(restored,true);
  const m=JSON.parse(readPrivate(path.join(source,'manifest.json')));
  check(m.status==='BACKUP_CREATED'&&m.candidate===CANDIDATE&&m.source==='Keo/test'&&m.checks?.snapshotCounts&&m.checks?.bsonChecksums&&m.checks?.catalogBeforeAfter,'manifest-policy');
  const catRaw=readPrivate(path.join(source,'catalog.ejson'));
  check(hash(catRaw)===m.catalogSha256,'catalog-hash');
  const catalog=BSON.EJSON.parse(catRaw.toString(),{relaxed:false});
  check(Array.isArray(m.collections)&&m.collections.length===catalog.length,'catalog-count');
  const expected=new Set(),names=new Set();
  let documents=0,bytes=0,indexCount=0;
  for(const c of m.collections){
    check(/^[a-zA-Z0-9_-]+$/.test(c.name)&&!names.has(c.name),'collection-name');names.add(c.name);
    const bn=c.name+'.bson',mn=c.name+'.metadata.json';
    expected.add(bn);expected.add(mn);
    const src=readPrivate(path.join(source,bn)),meta=readPrivate(path.join(source,mn));
    check(src.length===c.bytes&&hash(src)===c.sha256&&hash(meta)===c.metadataSha256,'source-digest');
    bytes+=src.length;check(bytes<=MAX,'backup-size');
    const a=rows(src),b=rows(readPrivate(path.join(restored,bn)));
    check(a.size===c.count&&a.size===b.size,'document-count');
    for(const [id,digest] of a)check(b.get(id)===digest,'raw-document-mismatch');
    const before=BSON.EJSON.parse(meta.toString(),{relaxed:false});
    const after=BSON.EJSON.parse(readPrivate(path.join(restored,mn)).toString(),{relaxed:false});
    const cat=catalog.filter(x=>x.info?.name===c.name);
    check(cat.length===1&&cat[0].info.type==='collection','catalog-entry');
    check(typed(before.options??{})===typed(cat[0].info.options??{})&&typed(indexes(before))===typed(indexes({indexes:cat[0].indexes})),'source-metadata-mismatch');
    check((after.type??'collection')==='collection'&&typed(before.options??{})===typed(after.options??{}),'restored-collection-options');
    check(c.indexCount===indexes(before).length&&typed(indexes(before))===typed(indexes(after)),'restored-indexes');
    documents+=a.size;indexCount+=c.indexCount;
  }
  check(names.has('users')&&documents===m.totalDocuments&&bytes===m.totalBsonBytes,'manifest-totals');
  const files=fs.readdirSync(restored);
  // Modern Database Tools add version-only prelude metadata to a directory
  // dump. Permit exactly this extra file, never unexpected BSON or indexes.
  if(files.includes('prelude.json')){
    const prelude=JSON.parse(readPrivate(path.join(restored,'prelude.json'),4096));
    check(prelude.ServerVersion==='8.0.40'&&prelude.ToolVersion==='100.20.1','restored-prelude-version');
  }
  check(files.filter(n=>n!=='prelude.json').sort().join('\n')===[...expected].sort().join('\n'),'unexpected-restored-files');
  check(fs.readdirSync(source).sort().join('\n')===[...expected,'manifest.json','catalog.ejson'].sort().join('\n'),'unexpected-source-files');
  return {collections:names.size,documents,indexes:indexCount,rawBsonExact:true,collectionOptions:true,indexSpecs:true};
}
module.exports={verify};
if(require.main===module){
  try{console.log('KEO_RESTORE_VERIFIED '+JSON.stringify(verify(process.argv[2],process.argv[3])));}
  catch(err){const safe=/^(?:manifest-policy|catalog-hash|catalog-count|collection-name|source-digest|backup-size|document-count|raw-document-mismatch|catalog-entry|source-metadata-mismatch|restored-collection-options|restored-indexes|manifest-totals|restored-prelude-version|unexpected-restored-files|unexpected-source-files|truncated-bson|invalid-bson-length|missing-id|duplicate-id|private-path-required|private-owner-required|private-file-too-large)$/;console.error('KEO_RESTORE_BLOCKED: '+(safe.test(err?.message)?err.message:'unclassified-check'));process.exitCode=1;}
}
