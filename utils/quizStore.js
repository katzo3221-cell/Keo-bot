'use strict';
const mongoose=require('mongoose');
const {User}=require('../models/User');
const {isAuthorized}=require('./authorization');
const {getMaxBet}=require('./gamblingState');
const {day}=require('./quizBank');
const MAX=Number.MAX_SAFE_INTEGER;
const c=name=>mongoose.connection.db.collection('quiz_'+name);
let initialization=null;
async function createIndexes(){
  await c('seen').createIndex({userId:1,questionId:1},{unique:true});
  await c('profiles').createIndex({correct:-1,answered:1});
  await c('awards').createIndex({createdAt:1});
  await c('gates').createIndex({expiresAt:1},{expireAfterSeconds:0});
}
function init(){
  if(!initialization) initialization=createIndexes().catch(err=>{initialization=null;throw err;});
  return initialization;
}
async function tx(fn){
  const session=await mongoose.startSession();
  try {return await session.withTransaction(()=>fn(session));}
  finally {await session.endSession();}
}
const seenKey=(uid,qid)=>uid+':'+qid;
async function unseen(ids,candidates){
  if(!candidates.length) return null;
  const keys=ids.flatMap(uid=>candidates.map(q=>seenKey(uid,q.id)));
  const found=await c('seen').find({_id:{$in:keys}},{projection:{_id:1}}).toArray();
  const known=new Set(found.map(x=>x._id));
  return candidates.find(q=>ids.every(uid=>!known.has(seenKey(uid,q.id))))||null;
}
async function reserve(ids,q){
  try {
    await tx(s=>c('seen').insertMany(ids.map(uid=>({_id:seenKey(uid,q.id),userId:uid,questionId:q.id,shownAt:new Date()})),{session:s}));
    return true;
  } catch(e){if(e.code===11000)return false;throw e;}
}
async function gate(uid,mode,now=Date.now()){
  const until=mode==='solo'?now+30000:Date.parse(day(now)+'T17:30:00.000Z');
  // 17:30 UTC is midnight in Myanmar; the date key is the local date.
  const key=uid+':'+mode;
  const filter={_id:key,$or:[{until:{$lte:now}},{until:{$exists:false}}]};
  try {
    const r=await c('gates').updateOne(filter,{$set:{until,expiresAt:new Date(until+86400000)}},{upsert:true});
    return !!(r.matchedCount||r.upsertedCount);
  } catch(e){if(e.code===11000)return false;throw e;}
}
async function eligible(uid,s){
  const q=User.findOne({userId:uid}).lean();
  if(s)q.session(s);
  const u=await q;
  if(!u||u.isBanned||!isAuthorized(u)||!Number.isSafeInteger(u.balance)||u.balance<0)throw Error('Quiz account unavailable');
  return u;
}
async function credit(uid,amount,s){
  if(!Number.isSafeInteger(amount)||amount<0)throw Error('Invalid quiz reward');
  const u=await eligible(uid,s);
  if(u.balance>MAX-amount)throw Error('Unsafe quiz balance');
  if(amount){
    const r=await User.updateOne({userId:uid,isBanned:{$ne:true},balance:{$gte:0,$lte:MAX-amount}},{$inc:{balance:amount}},{session:s});
    if(r.matchedCount!==1)throw Error('Quiz credit failed');
  }
}
async function once(id,fn){
  try{
    return await tx(async s=>{
      await c('awards').insertOne({_id:id,createdAt:new Date()},{session:s});
      return await fn(s);
    });
  }catch(e){if(e.code===11000){const found=await c('awards').findOne({_id:id});if(found)return null;}throw e;}
}
async function answer(id,uid,correct,reward=0){
  return once(id,async s=>{
    await eligible(uid,s);
    const p=await c('profiles').findOne({_id:uid},{session:s});
    const streak=correct?(p?.streak||0)+1:0;
    let paid=reward;
    if(reward){
      const today=day(), used=p?.soloDay===today?p.soloPaid||0:0;
      paid=Math.max(0,Math.min(reward,30000-used));
      await credit(uid,paid,s);
      await c('profiles').updateOne({_id:uid},{$set:{soloDay:today,soloPaid:used+paid}},{upsert:true,session:s});
    }
    await c('profiles').updateOne({_id:uid},{$inc:{answered:1,correct:correct?1:0,earned:paid},$set:{streak},$max:{bestStreak:streak}},{upsert:true,session:s});
    return paid;
  });
}
async function award(id,payouts){
  return once(id,async s=>{
    for(const [uid,amount] of payouts){
      await credit(uid,amount,s);
      await c('profiles').updateOne({_id:uid},{$inc:{earned:amount}},{upsert:true,session:s});
    }
    return true;
  });
}
// Event reward eligibility is global per player and uses settlement-day Myanmar time.
async function awardEvent(id,payouts,now=Date.now()){
  const today=day(now);
  return once(id,async s=>{
    const paid=[];
    // Stable write order; same user's profile is the transactional concurrency fence.
    for(const [uid,amount] of [...payouts].sort((a,b)=>a[0].localeCompare(b[0]))){
      if(!Number.isSafeInteger(amount)||amount<0)throw Error('Invalid event reward');
      if(!amount)continue;
      const p=await c('profiles').findOne({_id:uid},{session:s});
      // Retain every paid date, including the legacy single-date marker.
      // A delayed older settlement must not erase a newer claim.
      if(p?.eventRewardDay===today||p?.eventRewardDays?.includes(today))continue;
      const claimed=[today];
      if(typeof p?.eventRewardDay==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(p.eventRewardDay))
        claimed.push(p.eventRewardDay);
      await credit(uid,amount,s);
      await c('profiles').updateOne({_id:uid},{
        $addToSet:{eventRewardDays:{$each:claimed}},
        $max:{eventRewardDay:today},
        $inc:{earned:amount}
      },{upsert:true,session:s});
      paid.push([uid,amount]);
    }
    return paid;
  });
}
async function settlePvp(id,win,lose,bet){
  if(win===lose||!Number.isSafeInteger(bet)||bet<=0)throw Error('Invalid PvP wager');
  return once(id,async s=>{
    const w=await eligible(win,s), l=await eligible(lose,s);
    if(bet>getMaxBet(w)||bet>getMaxBet(l)||w.balance<bet||l.balance<bet||w.balance>MAX-bet)throw Error('PvP wager no longer eligible');
    const a=await User.updateOne({userId:lose,isBanned:{$ne:true},balance:{$gte:bet}},{$inc:{balance:-bet}},{session:s});
    const b=await User.updateOne({userId:win,isBanned:{$ne:true},balance:{$gte:bet,$lte:MAX-bet}},{$inc:{balance:bet}},{session:s});
    if(a.matchedCount!==1||b.matchedCount!==1)throw Error('PvP settlement failed');
    await c('profiles').updateOne({_id:win},{$inc:{pvpWins:1}},{upsert:true,session:s});
    await c('profiles').updateOne({_id:lose},{$inc:{pvpLosses:1}},{upsert:true,session:s});
    return true;
  });
}
const profile=uid=>c('profiles').findOne({_id:uid});
const top=()=>c('profiles').find({correct:{$gt:0}}).sort({correct:-1,answered:1,_id:1}).limit(30).toArray();
module.exports={init,unseen,reserve,gate,answer,award,awardEvent,settlePvp,eligible,profile,top};
