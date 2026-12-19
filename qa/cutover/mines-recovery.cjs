'use strict';
// Reviewed primitive for a future authorized private runner, not a CLI.
// Must be called only with verified B0 rows and all runtime writers excluded.
const assert=require('node:assert/strict');
const {integer,round}=require('./coin-conservation.cjs');
const {control,sessionTransaction,fenceWrite}=require('../../utils/zoo/cutover');
async function recoverMines(db,markerId,baseline){
  const r=round(baseline);if(!r)return 'not-pending';
  const balance=integer(baseline.balance),expected=balance+r.payout;
  assert.ok(Number.isSafeInteger(expected),'payout-overflow');
  assert.ok(typeof baseline.userId==='string'&&baseline._id!=null,'invalid-user');
  return sessionTransaction(db,async session=>{
    const marker=await control(db,session);
    assert.ok(marker?.phase==='paused'&&marker.id===markerId&&marker.protocol===1,'paused-marker-required');
    const users=db.collection('users');
    const current=await users.findOne({_id:baseline._id,userId:baseline.userId},{session});
    assert.ok(current,'player-missing');
    if(current.minesRound==null&&current.lastMinesSettlement?.id===r.id&&integer(current.lastMinesSettlement.payout)===r.payout){
      assert.equal(integer(current.balance),expected,'replay-balance-mismatch');return 'already-recovered';
    }
    const pending=round(current);
    assert.ok(pending?.id===r.id&&pending.payout===r.payout&&integer(current.balance)===balance,'baseline-mismatch');
    await fenceWrite(db,baseline.userId,session,'paused');
    const result=await users.updateOne({_id:baseline._id,userId:baseline.userId,balance,'minesRound.id':r.id,'minesRound.payout':r.payout,'lastMinesSettlement.id':{$ne:r.id}},
      {$inc:{balance:r.payout},$set:{minesRound:null,lastMinesSettlement:{id:r.id,payout:r.payout}}},{session});
    assert.equal(result.matchedCount,1,'recovery-conditional-update-failed');
    return 'recovered';
  });
}
module.exports={recoverMines};
