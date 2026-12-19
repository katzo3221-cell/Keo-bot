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
  assert.equal(ids.size,806);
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
  for(let i=0;i<32;i++){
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

test('math is exactly 50 local questions, ten per difficulty; non-math is 756',()=>{
  const counts=Object.fromEntries(bank.LEVELS.map(l=>[l,0]));
  let nonMath=0;
  for(let i=0;i<bank.LOCAL_COUNT;i++){
    const q=bank.localAt(i,'en');
    if(q.category==='math')counts[q.level]++;else nonMath++;
  }
  assert.deepEqual(Object.values(counts),[10,10,10,10,10]);
  assert.equal(nonMath,756);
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

// Every non-math category receives exactly 20 additional local questions.
test('local category counts retain the previous bank and add 20 per non-math category',()=>{
  const counts={};
  for(let i=0;i<bank.LOCAL_COUNT;i++){
    const q=bank.localAt(i,'en');
    counts[q.category]=(counts[q.category]||0)+1;
  }
  assert.deepEqual(counts,{"general":32,"math":50,"logic":32,"science":32,"physics":32,"chemistry":32,"biology":32,"geography":32,"history":31,"myanmar":32,"english":32,"technology":31,"computer":32,"astronomy":32,"animals":32,"nature":31,"sports":31,"gaming":31,"anime":31,"movies":31,"music":31,"literature":31,"food":31,"flags":31,"keo":31});
  const extras=[...require('../data/quizExtraA'),...require('../data/quizExtraB'),...require('../data/quizExtraC'),...require('../data/quizExtraD'),...require('../data/quizExtraE'),...require('../data/quizExtraF')];
  const added={};
  for(const row of extras){
    assert.notEqual(row[0],'math');
    const k=row[0]+':'+row[1];
    added[k]=(added[k]||0)+1;
  }
  assert.equal(extras.length,480);
  assert.equal(Object.keys(added).length,120);
  assert.ok(Object.values(added).every(n=>n===4));
});

test('server event can restart on the same day, but never overlap within a guild',async()=>{
  const {EventEmitter}=require('node:events');
  const {readFileSync}=require('node:fs');
  const {runInNewContext}=require('node:vm');
  const module={exports:{}}, locks=new Map(), replies=[];
  const activeGambling={
    acquire(uid){if(locks.has(uid))return null;const token={};locks.set(uid,token);return token;},
    release(uid,t){if(locks.get(uid)===t)locks.delete(uid);},
    has(uid){return locks.has(uid);}
  };
  const dependencies={
    'node:crypto':require('node:crypto'),
    'discord.js':{PermissionsBitField:{Flags:{ManageGuild:1}}},
    '../../models/User':{},
    '../../utils/helpers':{isOwner:()=>false},
    '../../utils/i18n':{L:(u,mm,en)=>en},
    '../../utils/gamblingState':{activeGambling,processingUsers:new Set()},
    '../../utils/legacyDrain':require('../utils/legacyDrain'),
    '../../utils/quizBank':bank,
    '../../utils/quizStore':{init:async()=>{},gate:async()=>{throw Error('Event must not use daily gate');}}
  };
  runInNewContext(readFileSync(require.resolve('../commands/quiz/quiz.js'),'utf8'),{
    module,require:name=>{if(!(name in dependencies))throw Error(name);return dependencies[name];},
    console:{error:()=>{}}
  });
  const execute=module.exports[0].execute;
  let releaseLobby;
  const waiting=new Promise(resolve=>{releaseLobby=resolve;});
  const launch=(uid,guild,{hold=false,fail=false,manager=true}={})=>execute({
    author:{id:uid},guild:{id:guild},member:{permissions:{has:()=>manager}},
    mentions:{users:{first:()=>null}},
    async reply(p){
      const desc=p.embeds[0].description;replies.push(desc);
      if(p.components.length){
        if(fail)throw Error('lobby send failed');
        if(hold)await waiting;
        return {createMessageComponentCollector(){
          const emitter=new EventEmitter();queueMicrotask(()=>emitter.emit('end'));return emitter;
        },edit:async()=>{}};
      }
      return {};
    }
  },['event'],{userId:uid,lang:'en'});
  const first=launch('a','guild1',{hold:true});
  await new Promise(resolve=>setImmediate(resolve));
  await launch('b','guild1');
  assert.equal(replies.at(-1),'A server quiz event is already active.');
  await launch('c','guild2');
  assert.equal(replies.at(-1),'At least two players required.');
  releaseLobby();await first;
  await launch('b','guild1');
  assert.equal(replies.at(-1),'At least two players required.');
  await launch('a','guild1',{fail:true});
  assert.match(replies.at(-1),/Quiz interrupted/);
  await launch('b','guild1');
  assert.equal(replies.at(-1),'At least two players required.');
  await launch('d','guild1',{manager:false});
  assert.match(replies.at(-1),/Only server managers/);
  assert.equal(locks.size,0);
});

test('full server event posts final ranking without original command reference and settles once',async()=>{
  const {EventEmitter}=require('node:events');
  const {readFileSync}=require('node:fs');
  const {runInNewContext}=require('node:vm');
  const module={exports:{}}, locks=new Map(), sent=[], awarded=[];
  const activeGambling={
    acquire(uid){if(locks.has(uid))return null;const token={};locks.set(uid,token);return token;},
    release(uid,t){if(locks.get(uid)===t)locks.delete(uid);},
    has(uid){return locks.has(uid);}
  };
  const dependencies={
    'node:crypto':require('node:crypto'),
    'discord.js':{PermissionsBitField:{Flags:{ManageGuild:1}}},
    '../../models/User':{},
    '../../utils/helpers':{isOwner:()=>true},
    '../../utils/i18n':{L:(u,mm,en)=>en},
    '../../utils/gamblingState':{activeGambling,processingUsers:new Set()},
    '../../utils/legacyDrain':require('../utils/legacyDrain'),
    '../../utils/quizBank':{...bank,pick:async()=>({text:'Question?',options:['A','B','C','D'],answer:0,level:bank.LEVELS[0],category:'general',source:'local'})},
    '../../utils/quizStore':{init:async()=>{},eligible:async()=>({}),reserve:async()=>true,answer:async()=>0,
      awardEvent:async(id,payouts)=>{awarded.push({id,payouts});return awarded.length===1?payouts:[];}}
  };
  runInNewContext(readFileSync(require.resolve('../commands/quiz/quiz.js'),'utf8'),{
    module,require:name=>{if(!(name in dependencies))throw Error(name);return dependencies[name];},
    console:{error:()=>{}}
  });
  const makeMsg=lobby=>({edit:async()=>{},createMessageComponentCollector(){
    const e=new EventEmitter();let ended=false;
    e.stop=()=>{if(!ended){ended=true;e.emit('end');}};
    if(lobby)setImmediate(()=>{
      e.emit('collect',{user:{id:'b'},customId:'join',deferReply:async()=>{},editReply:async()=>{}});
      setImmediate(()=>e.stop());
    });
    else setImmediate(()=>{
      for(const [id,answer] of [['a','quiz_0'],['b','quiz_1']])
        e.emit('collect',{user:{id},customId:answer,deferUpdate:async()=>{}});
    });
    return e;
  }});
  const message={author:{id:'a'},guild:{id:'guild'},mentions:{users:{first:()=>null}},
    async reply(){
      throw Object.assign(Error('MESSAGE_REFERENCE_UNKNOWN_MESSAGE'),{code:50035});
    },
    channel:{async send(data){sent.push(data);return makeMsg(data.components[0]?.components[0]?.custom_id==='join');}}
  };
  await module.exports[0].execute(message,['event'],{userId:'a',lang:'en'});
  assert.equal(sent.filter(p=>p.embeds[0].title.startsWith('🎉 Server Quiz •')).length,10);
  const result=sent.at(-1).embeds[0];
  assert.equal(result.title,'🏆 Server Quiz Results');
  assert.match(result.description,/a> — 10\/10 • 50,000 coins/);
  assert.match(result.description,/b> — 0\/10 • 0 coins/);
  assert.equal(awarded.length,1);
  assert.equal(JSON.stringify(awarded[0].payouts),JSON.stringify([['a',50000]]));
  assert.equal(locks.size,0);
  await module.exports[0].execute(message,['event'],{userId:'a',lang:'en'});
  assert.match(sent.at(-1).embeds[0].description,/a> — 10\/10 • 0 coins \(daily event reward already claimed\)/);
  assert.equal(awarded.length,2);
  assert.notEqual(awarded[0].id,awarded[1].id);
  assert.equal(locks.size,0);
});
