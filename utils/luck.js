const { Types } = require('mongoose');
const LuckEvent = require('../models/LuckEvent');
const COOLDOWN_MS = 10*60*1000;
const BOOSTED = new Set(['Rare','Super Rare','Epic','Ultra Epic','Legendary','Mythical']);
function luckEffect(net) { return Math.max(-0.10, Math.min(0.10, net * 0.001)); }
function signed(n) { return n > 0 ? `+${n}` : String(n); }
function luckPipeline(targetId, { expiring = process.env.ZOO_V2_ENABLED === '1', at = new Date() } = {}) {
  const match = { targetId };
  if (expiring) {
    const recent = Types.ObjectId.createFromTime(Math.floor((+at - 86400000) / 1000));
    match.$or = [{ expiresAt: { $gt: at } }, { expiresAt: { $exists: false }, _id: { $gte: recent } }];
  }
  return [
    {$match:match},
    {$group:{_id:null,prays:{$sum:{$cond:[{$eq:['$delta',1]},1,0]}},curses:{$sum:{$cond:[{$eq:['$delta',-1]},1,0]}}}}
  ];
}
function luckSummary(row) {
  const prays=row?.prays||0, curses=row?.curses||0, net=prays-curses;
  return {prays,curses,net,effect:luckEffect(net)};
}
async function getLuck(targetId, session=null, options) {
  const query = LuckEvent.aggregate(luckPipeline(targetId, options));
  if (session) query.session(session);
  const [row] = await query;
  return luckSummary(row);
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
module.exports={getLuck,luckPipeline,luckSummary,luckEffect,applyLuck,signed,COOLDOWN_MS};
