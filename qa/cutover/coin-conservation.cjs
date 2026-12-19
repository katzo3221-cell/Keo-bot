'use strict';
// Snapshot-only verifier. Does not connect to MongoDB or execute writes.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {mongo:{BSON}}=require('mongoose');
const hash=b=>createHash('sha256').update(b).digest('hex');
const exact=v=>BSON.EJSON.stringify(v,{relaxed:false});
function same(a,b){return exact(a)===exact(b);}
function integer(v){
  const n=typeof v==='number'?v: v?._bsontype==='Long'||v?._bsontype==='Int32'||v?._bsontype==='Double'?Number(v.toString()):NaN;
  assert.ok(Number.isSafeInteger(n)&&n>=0,'invalid-balance-or-payout');
  return n;
}
function key(d){assert.ok(d._id!=null&&typeof d.userId==='string'&&d.userId.length>0,'invalid-user-identity');return exact(d._id);}
function mapRows(rows){
  const map=new Map(),uids=new Set();
  for(const d of rows){const k=key(d);assert.ok(!map.has(k)&&!uids.has(d.userId),'duplicate-user');map.set(k,d);uids.add(d.userId);}
  return map;
}
function round(d){
  if(d.minesRound==null)return null;
  const r=d.minesRound;
  assert.ok(typeof r.id==='string'&&r.id.length>0,'invalid-pending-round');
  assert.notEqual(d.lastMinesSettlement?.id,r.id,'ambiguous-pending-round');
  return {id:r.id,payout:integer(r.payout)};
}
function verifyUsers(before,after,{recovered=false}={}){
  const a=mapRows(before),b=mapRows(after);
  assert.equal(a.size,b.size,'player-count-mismatch');
  let start=0n,end=0n,owed=0n,count=0;
  const ignored=new Set(['zooV2','zooCount','zooValue','collectedCount']);
  for(const [k,old] of a){
    const next=b.get(k);assert.ok(next&&old.userId===next.userId,'player-identity-mismatch');
    const bal=integer(old.balance),actual=integer(next.balance),pending=round(old);
    const payout=pending?.payout??0;
    start+=BigInt(bal);end+=BigInt(actual);owed+=BigInt(payout);
    if(pending)count++;
    if(recovered&&pending){
      assert.ok(Number.isSafeInteger(bal+payout),'payout-overflow');
      assert.equal(actual,bal+payout,'recovered-balance-mismatch');
      assert.equal(next.minesRound,null,'pending-round-not-cleared');
      assert.equal(next.lastMinesSettlement?.id,pending.id,'recovery-receipt-id-mismatch');
      assert.equal(integer(next.lastMinesSettlement?.payout),payout,'recovery-receipt-amount-mismatch');
    }else{
      assert.equal(actual,bal,'balance-changed');
      assert.ok(same(old.minesRound,next.minesRound)&&same(old.lastMinesSettlement,next.lastMinesSettlement),'persisted-round-changed');
    }
    // Preserve all non-migration fields, except exact authorized Mines recovery.
    const skip=new Set(ignored);
    if(recovered&&pending)for(const f of ['balance','minesRound','lastMinesSettlement'])skip.add(f);
    for(const f of new Set([...Object.keys(old),...Object.keys(next)])){
      if(skip.has(f))continue;
      assert.equal(Object.hasOwn(old,f),Object.hasOwn(next,f),'legacy-field-presence-changed');
      assert.ok(same(old[f],next[f]),'legacy-field-value-changed');
    }
  }
  assert.equal(end,start+(recovered?owed:0n),'total-balance-mismatch');
  return {players:a.size,pendingRounds:count,balanceBefore:String(start),balanceAfter:String(end),persistedPayouts:String(owed),recovered,pass:true};
}
function load(dir){
  const mf=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));
  assert.equal(mf.status,'BACKUP_CREATED','invalid-backup-manifest');
  assert.ok(mf.checks?.snapshotCounts&&mf.checks?.bsonChecksums&&mf.checks?.catalogBeforeAfter,'unverified-backup');
  const entry=mf.collections.find(c=>c.name==='users');
  assert.ok(entry&&entry.bytes<=64*1024*1024,'missing-or-oversize-users');
  const raw=fs.readFileSync(path.join(dir,'users.bson'));
  assert.equal(raw.length,entry.bytes,'users-byte-count');
  assert.equal(hash(raw),entry.sha256,'users-hash-mismatch');
  const rows=[];
  for(let i=0;i<raw.length;){
    assert.ok(raw.length-i>=5,'truncated-bson');
    const n=raw.readInt32LE(i);assert.ok(n>=5&&i+n<=raw.length,'invalid-bson-length');
    rows.push(BSON.deserialize(raw.subarray(i,i+n),{promoteValues:false}));i+=n;
  }
  assert.equal(rows.length,entry.count,'users-count-mismatch');
  return rows;
}
module.exports={verifyUsers,load,integer,round};
if(require.main===module){
  try{
    const [a,b,mode,...rest]=process.argv.slice(2);
    assert.ok(a&&b&&!rest.length&&['migration-only','mines-recovered'].includes(mode));
    const result=verifyUsers(load(a),load(b),{recovered:mode==='mines-recovered'});
    console.log(JSON.stringify(result));
  }catch{console.error('Coin conservation verification BLOCKED');process.exitCode=1;}
}
