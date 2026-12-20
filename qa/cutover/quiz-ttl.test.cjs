'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {mongo:{BSON}}=require('mongoose');
const {hash}=require('./private-policy.cjs');
const {compareCollections,verifyQuizExpiry}=require('./private-snapshot.cjs');
const now=new Date('2026-12-20T12:00:00Z');
const old={_id:1,expiresAt:new Date(+now-60000)},fresh={_id:2,expiresAt:new Date(+now+60000)};
const meta=BSON.EJSON.stringify({info:{name:'quiz_gates'},indexes:[{name:'expiresAt_1',key:{expiresAt:1},expireAfterSeconds:0}]},{relaxed:false});
function snap(rows,metadata=meta){
 const quizGates=rows.map(r=>BSON.serialize(r));
 return {quizGates,serverTime:now,collections:new Map([['quiz_gates',{count:rows.length,sha256:hash(Buffer.concat(quizGates)),metadata}],['users',{count:1,metadata:'users',sha256:'original'}],['quiz_awards',{count:1,metadata:'awards',sha256:'original'}]])};
}
const b=snap([old,fresh]),opts={allowQuizExpiry:true};
test('verified expired gate only',()=>{assert.equal(verifyQuizExpiry(b,snap([fresh])),1);compareCollections(b,snap([fresh]),opts);});
test('strict default refuses TTL deletion',()=>assert.throws(()=>compareCollections(b,snap([fresh]))));
test('unexpired missing gate rejected',()=>assert.throws(()=>compareCollections(b,snap([old]),opts)));
test('new gate rejected',()=>assert.throws(()=>compareCollections(b,snap([fresh,{...old,_id:3}]),opts)));
test('modified survivor rejected',()=>assert.throws(()=>compareCollections(b,snap([{...fresh,x:1}]),opts)));
test('index metadata change rejected',()=>assert.throws(()=>compareCollections(b,snap([fresh],meta+' '),opts)));
test('missing server time rejected',()=>assert.throws(()=>compareCollections(b,{...snap([fresh]),serverTime:null},opts)));
test('tampered raw evidence rejected',()=>assert.throws(()=>compareCollections(b,{...snap([fresh]),quizGates:[BSON.serialize(old)]},opts)));
test('reward and user changes remain strict',()=>{for(const name of ['users','quiz_awards']){const a=snap([fresh]);a.collections.get(name).sha256='changed';assert.throws(()=>compareCollections(b,a,opts));}});
test('missing entire collection rejected',()=>{const a=snap([]);a.collections.delete('quiz_gates');assert.throws(()=>compareCollections(b,a,opts));});
test('nonzero TTL respected',()=>{const m=meta.replace('"$numberInt":"0"','"$numberInt":"120"');assert.notEqual(m,meta);assert.throws(()=>compareCollections(snap([old,fresh],m),snap([fresh],m),opts));});
