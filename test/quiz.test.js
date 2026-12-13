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
  assert.equal(ids.size,1037);
  assert.equal(cats.size,25);
});
test('arithmetic bank keys match independent calculation',()=>{
  const offset=bank.LOCAL_COUNT-1000;
  for(let n=0;n<1000;n++){
    const i=n%200,a=21+Math.floor(i/10),b=2+i%10;
    const expected=[a+b,a*b,a*b+17,(a+b)*(a-b),(a*b+7)%13][Math.floor(n/200)];
    const q=bank.localAt(offset+n,'en');
    assert.equal(q.options[q.answer],String(expected));
  }
});
test('category selection never returns a known question and exhausts without repeat',async()=>{
  const seen=new Set();
  for(let i=0;i<2;i++){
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
  for(let i=bank.LOCAL_COUNT-1000;i<bank.LOCAL_COUNT;i++){
    const q=bank.localAt(i,'en');
    const ordered=q.options.map(Number).sort((a,b)=>a-b);
    counts[ordered.indexOf(Number(q.options[q.answer]))]++;
  }
  assert.ok(counts.every(n=>n>150));
});
