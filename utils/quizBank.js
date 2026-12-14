'use strict';
const { createHash, randomInt } = require('node:crypto');
const rows = [
  ...require('../data/quizStarter'),
  ...require('../data/quizExpansion'),
  ...require('../data/quizExtraA'),
  ...require('../data/quizExtraB'),
  ...require('../data/quizExtraC'),
  ...require('../data/quizExtraD'),
  ...require('../data/quizExtraE'),
  ...require('../data/quizExtraF')
];
// Keep the existing curated easy math item plus 49 original generated IDs.
// Retain a spaced subset from each old 200-item difficulty pool.
const MATH_PER_DIFFICULTY=10;
const GENERATED_MATH_INDICES=Object.freeze(selectMathIndices());
function selectMathIndices() {
  const selected=[];
  for(let tier=0;tier<5;tier++){
    const count=MATH_PER_DIFFICULTY-(tier===0?1:0);
    for(let k=0;k<count;k++) selected.push(tier*200+k*19);
  }
  return selected;
}
const CATEGORIES = Object.freeze(['general','math','logic','science','physics','chemistry','biology','geography','history','myanmar','english','technology','computer','astronomy','animals','nature','sports','gaming','anime','movies','music','literature','food','flags','keo']);
const LEVELS = Object.freeze(['easy','medium','hard','expert','legendary']);
const REWARDS = Object.freeze([500,1000,2000,3000,5000]);
const TIMES = Object.freeze([30,25,20,20,15]);
const LADDER = Object.freeze([500,1000,2000,3500,5000,8000,12000,20000,35000,50000]);
const normalize = s => String(s).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}+×−-]+/gu,' ').trim();
const idFor = q => createHash('sha256').update(normalize(q)).digest('hex');
function valid(q) {
  return !!q && CATEGORIES.includes(q.category) && LEVELS.includes(q.level) && typeof q.id==='string' && typeof q.text==='string' && q.text.length>0 && q.text.length<=500 && Array.isArray(q.options) && q.options.length===4 && q.options.every(x=>typeof x==='string' && x.length>0 && x.length<=150 && normalize(x)) && new Set(q.options.map(normalize)).size===4 && Number.isInteger(q.answer) && q.answer>=0 && q.answer<4;
}
function shuffle(a, rng=randomInt) { const result=[...a]; for(let i=result.length-1;i>0;i--){const j=rng(i+1); [result[i],result[j]]=[result[j],result[i]];} return result; }
function present(q,rng=randomInt) {
  const order=shuffle([0,1,2,3],rng);
  return {...q,options:order.map(i=>q.options[i]),answer:order.indexOf(q.answer)};
}
function localAt(i,lang) {
  if(i<rows.length) {
    const [category,level,en,mm,options,mmOptions]=rows[i];
    return {id:idFor(en),category,level,text:lang==='mm'?mm:en,options:lang==='mm'?(mmOptions||options):options,answer:0,source:'local'};
  }
  // Retained deterministic arithmetic exercises; keep original question IDs.
  const n=GENERATED_MATH_INDICES[i-rows.length], tier=Math.floor(n/200), k=n%200, a=21+Math.floor(k/10), b=2+k%10;
  let expr, result;
  if(tier===0){expr=a+' + '+b;result=a+b;}
  else if(tier===1){expr=a+' × '+b;result=a*b;}
  else if(tier===2){expr=a+' × '+b+' + 17';result=a*b+17;}
  else if(tier===3){expr='('+a+'² − '+b+'²)';result=a*a-b*b;}
  else {expr='('+a+' × '+b+' + 7) mod 13';result=(a*b+7)%13;}
  const en='What is '+expr+'?';
  // Stable, varied distractors; never reveal the key through numeric ordering.
  const spread=tier===4?1:Math.max(1,Math.floor(Math.sqrt(result)/2));
  const shifts=[[-2,1,3],[-3,-1,2],[1,2,4],[-4,-2,-1]][k%4];
  const alternatives=new Set([result]);
  for(const shift of shifts) {
    let value=result+shift*spread;
    if(tier===4)value=(value+13)%13;
    if(value>=0)alternatives.add(value);
  }
  for(let d=1;alternatives.size<4;d++) alternatives.add(tier===4?(result+d)%13:result+d);
  return {id:idFor(en),category:'math',level:LEVELS[tier],text:lang==='mm'?expr+' ၏ အဖြေမှာ ဘာလဲ။':en,options:[...alternatives].map(String),answer:0,source:'local'};
}
const LOCAL_COUNT=rows.length+GENERATED_MATH_INDICES.length;
let cache=[],pending=null,lastFetch=0;
async function refresh(fetcher=globalThis.fetch,now=Date.now()) {
  if(pending) return pending;
  if(typeof fetcher!=='function' || now-lastFetch<6000) return;
  lastFetch=now;
  pending=(async()=>{
    try {
      const resp=await fetcher('https://opentdb.com/api.php?amount=30&type=multiple&encode=url3986',{signal:AbortSignal.timeout(4000)});
      if(!resp.ok) return;
      const data=await resp.json();
      if(data.response_code!==0 || !Array.isArray(data.results)) return;
      const decode=x=>decodeURIComponent(String(x));
      // The API returns category labels, not numeric IDs.
      const map={'General Knowledge':'general','Entertainment: Books':'literature','Entertainment: Film':'movies','Entertainment: Music':'music','Entertainment: Television':'movies','Entertainment: Video Games':'gaming','Science & Nature':'science','Science: Computers':'computer','Science: Mathematics':'math','Sports':'sports','Geography':'geography','History':'history','Animals':'animals','Entertainment: Japanese Anime & Manga':'anime','Entertainment: Cartoon & Animations':'anime'};
      const fresh=[];
      for(const x of data.results.slice(0,30)) {
        try {
          const text=decode(x.question), category=map[decode(x.category)];
          const q={id:idFor(text),category,level:x.difficulty,text,options:[decode(x.correct_answer),...x.incorrect_answers.map(decode)],answer:0,source:'opentdb'};
          if(category!=='math' && valid(q)) fresh.push(q);
        } catch {}
      }
      cache=[...new Map([...cache,...fresh].map(q=>[q.id,q])).values()].slice(-100);
    } catch {} // local fallback on timeout or provider failure
  })();
  try { await pending; } finally { pending=null; }
}
async function pick({lang='mm',category='random',level=null,unseen,rng=randomInt,fetcher=globalThis.fetch}) {
  const matches=q=>valid(q)&&(category==='random'||q.category===category)&&(!level||q.level===level);
  // One shared online cache, no question bank copied per player.
  if(lang==='en' && category!=='math') {
    if(cache.length<20) await refresh(fetcher);
    const api=shuffle(cache.filter(matches),rng);
    if(api.length && rng(2)===0) {
      const q=await unseen(api);
      if(q) return present(q,rng);
    }
  }
  // Prefer one random category, avoiding overrepresentation by the generated math bank.
  if(category==='random') {
    for(const preferred of shuffle(CATEGORIES,rng)) {
      const preferredQuestion=await pick({lang,category:preferred,level,unseen,rng,fetcher});
      if(preferredQuestion)return preferredQuestion;
    }
    return null;
  }
  const start=rng(LOCAL_COUNT);
  let batch=[];
  for(let step=0;step<LOCAL_COUNT;step++) {
    const i=(start+step)%LOCAL_COUNT;
    const cat=i<rows.length?rows[i][0]:'math';
    const tier=i<rows.length?rows[i][1]:LEVELS[Math.floor(GENERATED_MATH_INDICES[i-rows.length]/200)];
    if((category==='random'||category===cat)&&(!level||level===tier)) {
      const q=localAt(i,lang);
      if(matches(q))batch.push(q);
    }
    if(batch.length===64 || step===LOCAL_COUNT-1) {
      if(batch.length) {const got=await unseen(shuffle(batch,rng));if(got)return present(got,rng);}
      batch=[];
    }
  }
  if(lang==='en' && category!=='math') {
    await refresh(fetcher);
    const got=await unseen(shuffle(cache.filter(matches),rng));
    if(got)return present(got,rng);
  }
  return null;
}
function day(now=Date.now()) { return new Date(now+23400000).toISOString().slice(0,10); }
function winner(scores) {const sorted=[...scores.entries()].sort((a,b)=>b[1]-a[1]);return sorted.length>1&&sorted[0][1]>sorted[1][1]?sorted[0][0]:null;}
module.exports={CATEGORIES,LEVELS,REWARDS,TIMES,LADDER,LOCAL_COUNT,normalize,idFor,valid,shuffle,present,localAt,pick,day,winner,refresh};
