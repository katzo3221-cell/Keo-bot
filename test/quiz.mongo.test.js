'use strict';
const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const mongoose=require('mongoose');
const {User}=require('../models/User');
const {RULES_VERSION}=require('../utils/authorization');
const store=require('../utils/quizStore');

const uri=process.env.QUIZ_TEST_MONGO_URI;
// Only use a loopback database explicitly named quiz_ci. Never run against production.
const allowed=typeof uri==='string' && /^mongodb:\/\/(?:127\.0\.0\.1|localhost):27017\/quiz_ci(?:\?|$)/.test(uri);
test('real replica-set quiz persistence and transactional settlements',{skip:!allowed},async()=>{
  await mongoose.connect(uri,{serverSelectionTimeoutMS:15000});
  try {
    await User.init();
    await Promise.all([store.init(),store.init()]);
    const a='quiz-ci-a',b='quiz-ci-b';
    await User.create([{userId:a,balance:100000,rulesAcceptedVersion:RULES_VERSION},{userId:b,balance:100000,rulesAcceptedVersion:RULES_VERSION}]);
    const balance=async uid=>(await User.findOne({userId:uid}).lean()).balance;
    const q1={id:'test-question-1'},q2={id:'test-question-2'};
    assert.equal(await store.reserve([a],q1),true);
    assert.equal(await store.reserve([b,a],q1),false);
    assert.equal(await store.unseen([b],[q1]),q1);
    const race=await Promise.all([store.reserve([a,b],q2),store.reserve([a,b],q2)]);
    assert.equal(race.filter(Boolean).length,1);
    assert.equal(await store.unseen([a,b],[q1,q2]),null);
    const now=Date.parse('2026-12-13T17:29:59Z');
    assert.equal(await store.gate(a,'solo',now),true);
    assert.equal(await store.gate(a,'solo',now+29999),false);
    assert.equal(await store.gate(a,'solo',now+30000),true);
    assert.equal(await store.gate(a,'daily',now),true);
    assert.equal(await store.gate(a,'daily',now),false);
    assert.equal(await store.gate(a,'daily',now+1000),true);
    const same=await Promise.all([store.answer('same',a,true,5000),store.answer('same',a,true,5000)]);
    assert.deepEqual(same.sort((x,y)=>Number(x)-Number(y)),[null,5000]);
    assert.equal(await balance(a),105000);
    for(let n=0;n<6;n++) await store.answer('solo:'+n,a,true,5000);
    assert.equal(await balance(a),130000);
    assert.equal(await store.award('tournament',[[a,5000]]),true);
    assert.equal(await store.award('tournament',[[a,5000]]),null);
    assert.equal(await store.settlePvp('pvp',a,b,1000),true);
    assert.equal(await store.settlePvp('pvp',a,b,1000),null);
    assert.equal(await balance(a),136000);assert.equal(await balance(b),99000);
    await assert.rejects(store.settlePvp('bad',a,b,100000));
    await User.updateOne({userId:b},{$set:{isBanned:true}});
    await assert.rejects(store.award('rollback',[[a,100],[b,100]]));
    assert.equal(await balance(a),136000);assert.equal(await balance(b),99000);
    assert.equal(await mongoose.connection.db.collection('quiz_awards').findOne({_id:'rollback'}),null);
    assert.equal((await store.profile(a)).pvpWins,1);
    await User.updateOne({userId:b},{$set:{isBanned:false}});
    const eventDay=Date.parse('2026-12-15T17:29:59Z');
    assert.deepEqual(await store.awardEvent('event-a',[[a,50000]],eventDay),[[a,50000]]);
    assert.deepEqual(await store.awardEvent('event-b',[[a,25000],[b,10000]],eventDay),[[b,10000]]);
    assert.equal(await store.awardEvent('event-a',[[a,50000]],eventDay),null);
    assert.equal(await balance(a),186000);
    assert.equal(await balance(b),109000);
    const next=eventDay+1000;
    const concurrent=await Promise.all([
      store.awardEvent('event-c',[[a,50000]],next),
      store.awardEvent('event-d',[[a,50000]],next)
    ]);
    assert.equal(concurrent.flat().length,1);
    assert.equal(await balance(a),236000);
    assert.deepEqual(await store.awardEvent('event-zero',[[b,0]],next),[]);
    assert.deepEqual(await store.awardEvent('event-next-b',[[b,25000]],next),[[b,25000]]);
    assert.equal(await balance(b),134000);
    await User.updateOne({userId:b},{$set:{isBanned:true}});
    const later=next+86400000;
    await assert.rejects(store.awardEvent('event-fail',[[a,100],[b,100]],later));
    assert.equal(await balance(a),236000);
    assert.deepEqual(await store.awardEvent('event-retry',[[a,100]],later),[[a,100]]);
    assert.equal(await balance(a),236100);
    // Reproduce out-of-order settlements across Myanmar midnight.
    const c='quiz-ci-midnight',d='quiz-ci-legacy-marker';
    await User.create([
      {userId:c,balance:100000,rulesAcceptedVersion:RULES_VERSION},
      {userId:d,balance:100000,rulesAcceptedVersion:RULES_VERSION}
    ]);
    const before=Date.parse('2026-12-20T17:29:59Z'),after=before+1000;
    assert.deepEqual(await store.awardEvent('midnight-new-first',[[c,100]],after),[[c,100]]);
    assert.deepEqual(await store.awardEvent('midnight-old-late',[[c,100]],before),[[c,100]]);
    assert.deepEqual(await store.awardEvent('midnight-new-repeat',[[c,100]],after),[]);
    assert.deepEqual(await store.awardEvent('midnight-old-repeat',[[c,100]],before),[]);
    assert.equal(await balance(c),100200);
    const cp=await store.profile(c);
    assert.equal(cp.eventRewardDay,'2026-12-21');
    assert.deepEqual([...cp.eventRewardDays].sort(),['2026-12-20','2026-12-21']);
    // A previously paid date from the deployed schema must survive an older award.
    await mongoose.connection.db.collection('quiz_profiles').insertOne({
      _id:d,eventRewardDay:'2026-12-21',earned:100
    });
    assert.deepEqual(await store.awardEvent('legacy-current-repeat',[[d,100]],after),[]);
    assert.deepEqual(await store.awardEvent('legacy-older-late',[[d,100]],before),[[d,100]]);
    assert.deepEqual(await store.awardEvent('legacy-current-repeat-2',[[d,100]],after),[]);
    assert.equal(await balance(d),100100);
    assert.deepEqual([...(await store.profile(d)).eventRewardDays].sort(),['2026-12-20','2026-12-21']);
    // Concurrent distinct events on adjacent days, followed by repeated attempts.
    const laterDay=after+86400000,latestDay=laterDay+86400000;
    const settled=await Promise.all([
      store.awardEvent('cross-concurrent-new',[[c,100]],latestDay),
      store.awardEvent('cross-concurrent-old',[[c,100]],laterDay)
    ]);
    assert.equal(settled.flat().length,2);
    assert.deepEqual(await store.awardEvent('cross-repeat-new',[[c,100]],latestDay),[]);
    assert.deepEqual(await store.awardEvent('cross-repeat-old',[[c,100]],laterDay),[]);
    assert.equal(await balance(c),100400);
    assert.equal((await store.profile(c)).eventRewardDay,'2026-12-23');
  }finally{await mongoose.disconnect();}
});
