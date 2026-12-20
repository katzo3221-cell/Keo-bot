'use strict';
// Offline fresh legacy B0 audit. Reads only private backup files, never DB.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {isDeepStrictEqual:equal}=require('node:util');
const {mongo:{BSON}}=require('mongoose');
const {hash,CANDIDATE}=require('./private-policy.cjs');
const {readPrivate,loadBackup}=require('./private-snapshot.cjs');
const {verifyUsers,integer,round}=require('./coin-conservation.cjs');
const {migrateUser,auditUser,migrationAnimal,summarizeState}=require('../../utils/zoo/migration');
const {findItemById}=require('../../data/shopItems');
const {isLegacyEquipment}=require('../../utils/zoo/legacyEquipment');
const check=(v,code)=>assert.ok(v,code);
const qty=v=>{const n=typeof v==='string'&&/^\d+$/.test(v)?Number(v):v;check(Number.isSafeInteger(n)&&n>=0,'invalid-inventory-quantity');return n;};
const sameRaw=(a,b)=>BSON.serialize({value:a}).equals(BSON.serialize({value:b}));
const entries=o=>Object.entries(o??{});
const own=(o,k)=>Object.hasOwn(o??{},k);
const sort=o=>Object.entries(o).sort(([a],[b])=>a.localeCompare(b));
const add=(o,k,n)=>{if(n){const value=(o[k]??0)+n;check(Number.isSafeInteger(value),'inventory-overflow');o[k]=value;}};
function audit(b0){
  const coin=verifyUsers(b0.users,b0.users);
  check(b0.users.length>0,'empty-player-baseline');
  for(const name of ['zoo_cutover','animal_transactions','animal_escrows','unique_instances','unique_allocations','unique_ownership_history']){
    check(!b0.collections.get(name)?.count,'unexpected-v2-data');
  }
  let animals=0n,gear=0n;
  for(const raw of b0.users){
    const u=BSON.deserialize(BSON.serialize(raw)),before=BSON.serialize(raw);
    check(u.zooV2==null,'unexpected-v2-player');
    const r=round(raw);if(r)check(Number.isSafeInteger(integer(raw.balance)+r.payout),'payout-overflow');
    const result=migrateUser(u),state=result.state,projection=auditUser(u,state,result);
    check(state.version===2&&!state.quarantine?.length&&!result.unresolvedRepairs?.length,'unresolved-quarantine');
    check(equal(state.claimed??[],[]),'unexpected-claimed-reward');
    const expected=Object.create(null),actual=Object.create(null);
    for(const [k,v] of entries(u.zoo)){const id=migrationAnimal(k);check(id,'unmapped-animal');add(expected,id,qty(v));}
    for(const [k,v] of entries(state.owned)){add(actual,k,qty(v));animals+=BigInt(v);}
    check(equal(sort(expected),sort(actual))&&projection.before.animals===projection.after.animals,'animal-conservation');
    for(const k of u.collectedAnimals??[]){const id=migrationAnimal(k);check(id&&own(state.discoveries,id),'discovery-conservation');}
    const generic=Object.create(null),observed=Object.create(null);
    const gearIds=new Set([...Object.keys(u.storedItems??{}),...(u.items??[]),...Object.keys(u.itemUses??{})]);
    for(const id of gearIds){
      const stored=own(u.storedItems,id)?qty(u.storedItems[id]):0;
      const slots=(u.items??[]).flatMap((v,i)=>v===id?[i]:[]);
      const hasUses=own(u.itemUses,id);
      gear+=BigInt(stored)+BigInt(slots.length);
      if(isLegacyEquipment(id)){
        const a=state.legacyEquipment?.[id];
        if(stored)check(a?.stored?.quantity===stored&&sameRaw(raw.storedItems[id],a.stored.raw),'legacy-gear-storage');
        if(slots.length){
          check(equal(a?.equipped?.slots,slots)&&a?.equipped?.durability?.status!=='unresolved','legacy-gear-slots');
          if(hasUses)check(sameRaw(raw.itemUses[id],a.equipped.durability.raw),'legacy-gear-durability');
        }else check(!hasUses,'orphaned-legacy-durability');
      }else{
        const item=findItemById(id);
        check(item,'unmapped-gear');
        if(stored)add(generic,item.code+':'+item.maxUses,stored);
        if(slots.length){const d=qty(u.itemUses?.[id]??item.maxUses);check(d>0,'generic-gear-durability');add(generic,item.code+':'+d,slots.length);}
        else check(!hasUses,'orphaned-generic-durability');
      }
    }
    for(const [code,stack] of entries(state.equipment))for(const [d,n] of entries(stack))add(observed,code+':'+d,qty(n));
    for(const g of Object.values(state.equipped??{}))add(observed,g.code+':'+g.durability,1);
    check(equal(sort(generic),sort(observed)),'generic-gear-conservation');
    summarizeState(state);
    check(equal(migrateUser({...u,zooV2:state}).state,state),'non-idempotent-projection');
    check(before.equals(BSON.serialize(raw))&&equal(u,BSON.deserialize(before)),'baseline-mutation');
  }
  return {candidate:CANDIDATE,players:coin.players,animals:String(animals),gear:String(gear),pendingRounds:coin.pendingRounds,persistedPayouts:coin.persistedPayouts,fullConservationAuditPassed:true};
}
module.exports={audit};
if(require.main===module){
  try{
    const work=process.argv[2],phase=process.argv[3]??'B0';
    check(['B0','R0'].includes(phase),'invalid-audit-phase');
    const dir=path.join(work,phase),enc=path.join(work,phase+'.enc');
    const proof=JSON.parse(readPrivate(path.join(work,phase+'.restore.json')));
    check(proof.phase===phase&&proof.isolatedRestoreVerified===true&&proof.encryptionRoundtripVerified===true,'restore-proof-required');
    const b0=loadBackup(dir,proof.manifestSha256,proof.encryptedSha256,enc);
    const result={...audit(b0),auditB0ManifestSha256:proof.manifestSha256};
    fs.writeFileSync(path.join(work,phase+'.audit.json'),JSON.stringify(result,null,2)+'\n',{mode:0o600,flag:'wx'});
    console.log('KEO_'+phase+'_AUDIT_PASS '+JSON.stringify(result));
  }catch{console.error('KEO_B0_AUDIT_BLOCKED: offline conservation review required');process.exitCode=1;}
}
