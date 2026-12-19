'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const SHA='d99e850c62f19370808002e56fcad10ddd8cfc69';
const URI='mongodb://127.0.0.1:27017/zoo_v2_test?replicaSet=rs0&directConnection=true';
const FIXTURE='keo-zoo-remediation-mongo';
const SRC='keo_restore_rehearsal', COPY='keo_restore_checkpoint';
const hash=b=>createHash('sha256').update(b).digest('hex');
let stage='checkout',client;
const out={candidate:SHA,artifact:17286026980,checks:{},status:'FAIL'};
const check=(v)=>assert.ok(v);
const safeExec=(cmd,args,opts={})=>execFileSync(cmd,args,{encoding:'utf8',maxBuffer:24*1024*1024,stdio:['ignore','pipe','pipe'],...opts});
const docker=(...a)=>safeExec('docker',['exec',FIXTURE,...a]);
async function main(){
  const root=path.resolve(process.argv[2]),dir=path.resolve(process.argv[3]);
  check(safeExec('git',['-C',root,'rev-parse','HEAD']).trim()===SHA);
  check(!safeExec('git',['-C',root,'status','--porcelain']).trim());
  check(!process.env.ZOO_MIGRATION_URI&&!process.env.MONGO_URI&&!process.env.ZOO_ADMIN_URI&&!process.env.ZOO_PREFLIGHT_REPORT_PASSPHRASE);
  const {mongo:{MongoClient,BSON}}=require(path.join(root,'node_modules/mongoose'));
  const cutover=require(path.join(root,'utils/zoo/cutover'));
  const {migrateUser,auditUser,summarizeState}=require(path.join(root,'utils/zoo/migration'));
  const ejson=v=>BSON.EJSON.stringify(v,{relaxed:false});
  const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
  const typed=v=>JSON.stringify(canonical(BSON.EJSON.serialize(v,{relaxed:false})));
  const sort=(a,b)=>a.name.localeCompare(b.name);
  const read=n=>fs.readFileSync(path.join(dir,n));
  const manifest=JSON.parse(read('manifest.json'));
  stage='archive-evidence';
  check(manifest.source==='Keo/test'&&manifest.candidate===SHA&&manifest.status==='BACKUP_CREATED');
  check(manifest.totalDocuments===5362&&manifest.collections.length===7);
  check(hash(read('catalog.ejson'))===manifest.catalogSha256);
  const catalog=BSON.EJSON.parse(read('catalog.ejson').toString(),{relaxed:false});
  const expected=['manifest.json','catalog.ejson'];
  let total=0;
  for(const item of manifest.collections){
    check(/^[a-zA-Z0-9_-]+$/.test(item.name));
    const bn=item.name+'.bson',mn=item.name+'.metadata.json';
    expected.push(bn,mn);
    const raw=read(bn);
    check(raw.length===item.bytes&&hash(raw)===item.sha256&&hash(read(mn))===item.metadataSha256);
    let i=0,n=0;
    while(i<raw.length){const len=raw.readInt32LE(i);check(len>=5&&i+len<=raw.length&&raw[i+len-1]===0);BSON.deserialize(raw.subarray(i,i+len),{promoteValues:false});i+=len;n++;}
    check(n===item.count);total+=n;
  }
  check(total===manifest.totalDocuments);
  assert.deepEqual(fs.readdirSync(dir).sort(),expected.sort());
  out.checks.archiveIntegrity=true;
  stage='isolated-target';
  check(safeExec('docker',['inspect','--format','{{index .Config.Labels "keo.restore.rehearsal"}}',FIXTURE]).trim()==='17286026980');
  client=await new MongoClient(URI,{serverSelectionTimeoutMS:5000}).connect();
  const admin=client.db('admin');
  const hello=await admin.command({hello:1});
  const build=await admin.command({buildInfo:1});
  check(hello.setName==='rs0'&&hello.isWritablePrimary===true&&hello.hosts.length===1&&hello.hosts[0]==='localhost:27017');
  check(build.version.startsWith('8.0.'));
  out.mongoVersion=build.version;
  const fresh=async name=>check(!(await admin.command({listDatabases:1,nameOnly:true})).databases.some(d=>d.name===name));
  await fresh(SRC);await fresh(COPY);
  out.checks.isolatedFreshTarget=true;
  stage='initial-restore';
  // The workflow copies only the verified dump directory into this labeled
  // disposable container. No URI is accepted from environment or arguments.
  docker('mongorestore','--host','127.0.0.1:27017','--nsInclude','test.*','--nsFrom','test.*','--nsTo',SRC+'.*','--stopOnError','--dir','/tmp/keo-restore-input');
  const src=client.db(SRC);
  stage='initial-bson-and-metadata';
  const restored=(await src.listCollections({},{nameOnly:false,promoteValues:false}).toArray()).sort(sort);
  assert.deepEqual(restored.map(x=>x.name),manifest.collections.map(x=>x.name).sort((a,b)=>a.localeCompare(b)));
  let restoredCount=0,indexCount=0;
  const indexShape=({ns,key,...rest})=>({key:Object.entries(key),...rest});
  for(const item of manifest.collections){
    const col=src.collection(item.name);
    const from=catalog.find(x=>x.info.name===item.name),to=restored.find(x=>x.name===item.name);
    check(from&&to&&from.info.type===to.type);
    check(typed(from.info.options??{})===typed(to.options??{}));
    const indexes=(await col.listIndexes({promoteValues:false}).toArray()).sort(sort);
    check(typed(from.indexes.slice().sort(sort).map(indexShape))===typed(indexes.map(indexShape)));
    check(indexes.length===item.indexCount);
    const digest=createHash('sha256');let count=0,size=0;
    for await(const raw of col.find({},{raw:true}).sort({_id:1})){check(Buffer.isBuffer(raw));digest.update(raw);count++;size+=raw.length;}
    check(count===item.count&&size===item.bytes&&digest.digest('hex')===item.sha256);
    restoredCount+=count;indexCount+=indexes.length;
  }
  out.restored={collections:restored.length,documents:restoredCount,indexes:indexCount};
  out.checks.rawBsonExact=true;out.checks.collectionOptions=true;out.checks.indexSpecifications=true;
  stage='migration-projection';
  const users=src.collection('users');
  const plans=new Map();let animals=0,worms=0,quarantine=0,duplicateSlots=0,gearOccurrences=0;
  for await(const u of users.find({}).sort({_id:1})){
    const r=migrateUser(u),state=r.state,totals=summarizeState(state),audit=auditUser(u,state,r);
    check(!u.zooV2||u.zooV2.version!==2); // snapshot was independently reported legacy-only
    check(audit.before.animals===audit.after.animals);
    check(typed(audit.migration.originalAnimals)===typed(audit.migration.activeAnimals));
    check((state.quarantine??[]).length===0);
    for(const [id,archive] of Object.entries(state.legacyEquipment??{})){
      if(Object.hasOwn(u.storedItems??{},id))check(typed(archive.stored.raw)===typed(u.storedItems[id]));
      if(Object.hasOwn(u.itemUses??{},id))check(typed(archive.equipped.durability.raw)===typed(u.itemUses[id]));
      check((archive.equipped?.slots?.length??0)===(u.items??[]).filter(x=>x===id).length);
      gearOccurrences+=archive.equipped?.slots?.length??0;
    }
    const originalTyped=await users.findOne({_id:u._id},{promoteValues:false});
    plans.set(String(u._id),{state,totals,originalTyped});
    animals+=audit.after.animals;worms+=state.owned.worm??0;quarantine+=state.quarantine.length;
    duplicateSlots+=state.migrationDuplicateSlots?.length??0;
  }
  check(plans.size>0);
  out.projection={players:plans.size,animals,worms,quarantine,duplicateSlots,archivedEquipped:gearOccurrences};
  out.checks.migrationProjection=true;
  stage='isolated-migration';
  const marker=await cutover.prepare(src);
  // CLI apply is deliberately confined to the disposable loopback target.
  const env={PATH:process.env.PATH,HOME:process.env.HOME,ZOO_MIGRATION_URI:URI,ZOO_MIGRATION_DB:SRC};
  const runMigration=()=>{const {spawnSync}=require('node:child_process');const r=spawnSync(process.execPath,['scripts/zoo-migrate.js','--apply'],{cwd:root,env,encoding:'utf8',maxBuffer:24*1024*1024});check(r.status===0&&!r.error);const m=r.stderr.match(/checked (\d+) \| written (\d+)/);check(m);return {checked:Number(m[1]),written:Number(m[2])};};
  const first=runMigration();check(first.checked===plans.size&&first.written===plans.size);
  for await(const u of users.find({},{promoteValues:false})){
    const p=plans.get(String(u._id));check(p);
    // Convert JS projection through the same BSON serializer used by the driver.
    const expected=BSON.deserialize(BSON.serialize({zooV2:p.state,...p.totals}),{promoteValues:false});
    for(const [k,v] of Object.entries(expected))check(typed(u[k])===typed(v));
    const excluded=new Set(['zooV2',...Object.keys(p.totals)]);
    const unchanged=obj=>Object.fromEntries(Object.entries(obj).filter(([k])=>!excluded.has(k)));
    check(typed(unchanged(u))===typed(unchanged(p.originalTyped)));
  }
  // Non-user legacy data must stay bit-for-bit unchanged.
  for(const item of manifest.collections.filter(x=>x.name!=='users')){
    const digest=createHash('sha256');let count=0;
    for await(const raw of src.collection(item.name).find({},{raw:true}).sort({_id:1})){digest.update(raw);count++;}
    check(count===item.count&&digest.digest('hex')===item.sha256);
  }
  const beforeRepeat=await cutover.checkpoint(src);
  const repeat=runMigration();check(repeat.checked===plans.size&&repeat.written===0);
  assert.deepEqual(await cutover.checkpoint(src),beforeRepeat);
  await cutover.assertWriterFences(src,marker);
  await cutover.verifyEscrowReferences(src);
  out.migration={first,repeat};
  out.checks.appliedProjection=true;out.checks.legacyFieldsPreserved=true;out.checks.nonUserCollectionsPreserved=true;out.checks.idempotency=true;
  stage='paused-checkpoint-restore';
  await fresh(COPY);
  const cp=await cutover.checkpoint(src);
  docker('mongodump','--host','127.0.0.1:27017','--db',SRC,'--archive=/tmp/keo-paused-checkpoint.archive');
  docker('mongorestore','--host','127.0.0.1:27017','--archive=/tmp/keo-paused-checkpoint.archive','--nsFrom',SRC+'.*','--nsTo',COPY+'.*','--stopOnError');
  const copy=client.db(COPY);
  const proof=await cutover.verifyRestore(src,copy,cp);
  assert.deepEqual(proof.collections,cp.collections);
  await cutover.verifyEscrowReferences(copy);
  check((await cutover.control(src)).phase==='paused'&&(await cutover.control(copy)).phase==='paused');
  out.checkpoint={collections:Object.keys(cp.collections).length,documents:Object.values(cp.collections).reduce((n,v)=>n+v.count,0)};
  out.checks.pausedCheckpointRestore=true;out.checks.noActualCloneActivation=true;
  stage='synthetic-quarantine-checkpoint';
  const sn='keo_restore_synthetic_quarantine',tn='keo_restore_synthetic_quarantine_copy';
  await fresh(sn);await fresh(tn);
  const s=client.db(sn),t=client.db(tn);
  await cutover.prepare(s);
  const fixture={userId:'synthetic-quarantine-only',zooV2:{version:2,quarantine:[{area:'zoo',key:'synthetic-unmapped',value:'05'}],legacyEquipment:{sword1:{equipped:{durability:{raw:'05'}}}},claimed:['synthetic-claim']},balance:123};
  await s.collection('users').insertOne(fixture);
  const sp=await cutover.checkpoint(s);
  for(const info of await s.listCollections().toArray()){
    await t.createCollection(info.name,info.options);
    for await(const row of s.collection(info.name).find({},{promoteValues:false}))await t.collection(info.name).insertOne(row);
  }
  await cutover.verifyRestore(s,t,sp);
  await t.collection('users').updateOne({userId:fixture.userId},{$set:{'zooV2.quarantine':[]}});
  await assert.rejects(cutover.verifyRestore(s,t,sp),/zoo-checkpoint-mismatch/);
  out.checks.syntheticQuarantineTamperRejected=true;
  out.status='PASS';
}
(async()=>{try{await main();}catch{out.blockedStage=stage;process.exitCode=1;}finally{
  try{await client?.close();}catch{out.status='FAIL';out.blockedStage='cleanup';process.exitCode=1;}
  // Only fixed status flags and aggregate counts; no player or raw BSON data.
  console.log('ISOLATED_RESTORE_RESULT '+JSON.stringify(out));
}})().catch(()=>{console.error('Isolated restore runner failed.');process.exitCode=1;});
