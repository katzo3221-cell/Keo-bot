const LuckEvent = require('../models/LuckEvent');
const COOLDOWN_MS = 10*60*1000;
const DURATION_MS = 24*60*60*1000;
const BOOSTED = new Set(['Rare','Super Rare','Epic','Ultra Epic','Legendary','Mythical']);
function luckEffect(net) { return Math.max(-0.10, Math.min(0.10, net * 0.001)); }
function signed(n) { return n > 0 ? `+${n}` : String(n); }
async function getLuck(targetId, session=null, now=Date.now()) {
  const query = LuckEvent.aggregate([
    {$match:{targetId,expiresAt:{$gt:new Date(now)}}},
    {$group:{_id:null,prays:{$sum:{$cond:[{$eq:['$delta',1]},1,0]}},curses:{$sum:{$cond:[{$eq:['$delta',-1]},1,0]}},next:{$min:'$expiresAt'}}}
  ]);
  if (session) query.session(session);
  const [row] = await query;
  const prays=row?.prays||0, curses=row?.curses||0, net=prays-curses;
  return {prays,curses,net,effect:luckEffect(net),next:row?.next||null};
}
// Keep the total non-protected weight constant so Divine/Celestial probabilities are unchanged.
function applyLuck(weights, effect) {
  if (!effect) return weights;
  const normal = weights.filter(w=>!['Divine','Celestial'].includes(w.rank));
  const sum=normal.reduce((a,w)=>a+w.weight,0);
  const changed=normal.reduce((a,w)=>a+w.weight*(BOOSTED.has(w.rank)?1+effect:1),0);
  if (!changed) return weights;
  return weights.map(w=>['Divine','Celestial'].includes(w.rank)?w:{...w,weight:w.weight*(BOOSTED.has(w.rank)?1+effect:1)*sum/changed});
}
module.exports={getLuck,luckEffect,applyLuck,signed,COOLDOWN_MS,DURATION_MS};
