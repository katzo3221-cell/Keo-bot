'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {compareCheckpointExceptQuiz}=require('./refresh-activation.cjs');
const cp={protocol:1,id:'fixture',generation:1,fences:'f',source:'test',collections:{users:{count:221,sha256:'a'},quiz_gates:{count:3,sha256:'b'},quiz_awards:{count:9,sha256:'c'}}};
test('only quiz checkpoint digest may differ after independent TTL proof',()=>{const n=structuredClone(cp);n.collections.quiz_gates={count:2,sha256:'d'};compareCheckpointExceptQuiz(cp,n);});
test('all nonquiz checkpoint fields remain strict',()=>{for(const key of ['protocol','id','generation','fences','source']){const n=structuredClone(cp);n[key]='changed';assert.throws(()=>compareCheckpointExceptQuiz(cp,n));}for(const key of ['users','quiz_awards']){const n=structuredClone(cp);n.collections[key].sha256='changed';assert.throws(()=>compareCheckpointExceptQuiz(cp,n));}const n=structuredClone(cp);n.collections.extra={count:0};assert.throws(()=>compareCheckpointExceptQuiz(cp,n));});
