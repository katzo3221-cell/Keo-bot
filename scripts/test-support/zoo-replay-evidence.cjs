'use strict';

const {createHash}=require('node:crypto');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function renderInput(outcome) {
  // Exact fields used by the renderer cache key and drawing code.
  return [outcome.winner,outcome.rounds,outcome.teams.map(team=>team.map(({id,hp,maxHp})=>[id,hp,maxHp]))];
}
function outcomeEvidence(outcome) {
  const input=renderInput(outcome);
  return {input,inputDigest:hash(input),outcomeDigest:hash(outcome)};
}
function receiptEvidence(row) {
  return {id:row._id,actor:row.actor,kind:row.kind,resultDigest:hash(row.result),
    ...(row.kind==='battle-pve'?outcomeEvidence(row.result.outcome):{})};
}
module.exports={hash,renderInput,outcomeEvidence,receiptEvidence};
