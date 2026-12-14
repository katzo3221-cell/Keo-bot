'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const bank=require('../utils/quizBank');

test('all local question IDs are unique and stable across both languages',()=>{
  const ids=new Set(), cats=new Set();
  for(let i=0;i<bank.LOCAL_COUNT;i++){
    const en=bank.localAt(i,'en'),mm=bank.localAt(i,'mm');
    assert.ok(bank.valid(en));assert.ok(bank.valid(mm));
    assert.equal(en.id,mm.id);assert.ok(!ids.has(en.id));
    ids.add(en.id);cats.add(en.category);
    for(let seed=0;seed<4;seed++){
      const shuffled=bank.present(en,n=>seed%n);
      assert.equal(shuffled.options[shuffled.answer],en.options[en.answer]);
    }
  }
  assert.equal(ids.size,326);
  assert.equal(cats.size,25);
});
test('arithmetic bank keys match independent calculation',()=>{
  const offset=bank.LOCAL_COUNT-49;
  let at=offset;
  for(let tier=0;tier<5;tier++){
    for(let k=0;k<(tier===0?9:10);k++){
      const i=k*19,a=21+Math.floor(i/10),b=2+i%10;
      const expected=[a+b,a*b,a*b+17,(a+b)*(a-b),(a*b+7)%13][tier];
      const q=bank.localAt(at++,'en');
      assert.equal(q.options[q.answer],String(expected));
      const expr=[a+' + '+b,a+' × '+b,a+' × '+b+' + 17','('+a+'² − '+b+'²)','('+a+' × '+b+' + 7) mod 13'][tier];
      assert.equal(q.id,bank.idFor('What is '+expr+'?'));
    }
  }
  assert.equal(at,bank.LOCAL_COUNT);
});
test('category selection never returns a known question and exhausts without repeat',async()=>{
  const seen=new Set();
  for(let i=0;i<12;i++){
    const q=await bank.pick({lang:'mm',category:'logic',rng:()=>0,unseen:async list=>list.find(x=>!seen.has(x.id))||null});
    assert.ok(q);assert.equal(q.category,'logic');assert.ok(!seen.has(q.id));seen.add(q.id);
  }
  assert.equal(await bank.pick({lang:'mm',category:'logic',rng:()=>0,unseen:async list=>list.find(x=>!seen.has(x.id))||null}),null);
});
test('Myanmar midnight, reward ladder and PvP tie',()=>{
  assert.equal(bank.day(Date.parse('2026-12-13T17:29:59Z')),'2026-12-13');
  assert.equal(bank.day(Date.parse('2026-12-13T17:30:00Z')),'2026-12-14');
  assert.equal(bank.LADDER.length,10);
  assert.equal(bank.LADDER.at(-1),50000);
  assert.ok(bank.LADDER.every((x,i)=>!i||x>bank.LADDER[i-1]));
  assert.equal(bank.winner(new Map([['a',3],['b',3]])),null);
  assert.equal(bank.winner(new Map([['a',4],['b',3]])),'a');
});
test('API failures fall back to local questions',async()=>{
  const q=await bank.pick({lang:'en',category:'myanmar',rng:()=>0,fetcher:async()=>{throw Error('offline')},unseen:async list=>list[0]||null});
  assert.ok(q);assert.equal(q.source,'local');
});

test('math answers are not predictably the smallest option',()=>{
  const counts=[0,0,0,0];
  for(let i=bank.LOCAL_COUNT-49;i<bank.LOCAL_COUNT;i++){
    const q=bank.localAt(i,'en');
    const ordered=q.options.map(Number).sort((a,b)=>a-b);
    counts[ordered.indexOf(Number(q.options[q.answer]))]++;
  }
  assert.ok(counts.filter(n=>n>0).length>=3);
});

test('math is exactly 50 local questions, ten per difficulty; non-math is 276',()=>{
  const counts=Object.fromEntries(bank.LEVELS.map(l=>[l,0]));
  let nonMath=0;
  for(let i=0;i<bank.LOCAL_COUNT;i++){
    const q=bank.localAt(i,'en');
    if(q.category==='math')counts[q.level]++;else nonMath++;
  }
  assert.deepEqual(Object.values(counts),[10,10,10,10,10]);
  assert.equal(nonMath,276);
});
test('math exhausts at 50 in either language, even with online questions',async()=>{
  const fake=async()=>({ok:true,json:async()=>({response_code:0,results:[
    {category:'Science: Mathematics',difficulty:'easy',question:'Online math sentinel?',correct_answer:'A',incorrect_answers:['B','C','D']},
    {category:'General Knowledge',difficulty:'easy',question:'Online general sentinel?',correct_answer:'A',incorrect_answers:['B','C','D']}
  ]})});
  await bank.refresh(fake,Date.now()+60000);
  // A non-math online question remains available; math must stay local.
  const online=await bank.pick({lang:'en',category:'general',rng:()=>0,fetcher:fake,unseen:async list=>list.find(q=>q.source==='opentdb')||null});
  assert.equal(online?.source,'opentdb');
  for(const lang of ['en','mm']){
    const seen=new Set();
    const unseen=async list=>list.find(q=>!seen.has(q.id))||null;
    for(let i=0;i<50;i++){
      const q=await bank.pick({lang,category:'math',rng:()=>0,fetcher:fake,unseen});
      assert.ok(q);assert.equal(q.source,'local');assert.ok(!seen.has(q.id));seen.add(q.id);
    }
    assert.equal(await bank.pick({lang,category:'math',rng:()=>0,fetcher:fake,unseen}),null);
  }
});
