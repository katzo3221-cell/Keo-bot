'use strict';
// Durable one-use writer ticket. No TTL, automatic takeover or unlock.
// Only a separately authorized operator may provision a NEW ticket after
// proving every previous writer is stopped. This code cannot provision one.
const {randomUUID}=require('node:crypto');
const WC={w:'majority'};
const COLLECTION='legacy_writer_control';
const KEY='bridge';
const fail=code=>{throw Error(code);};
function createWriterGuard(db,{instance=randomUUID()}={}){
  const col=db.collection(COLLECTION);
  let held=false, ticket;
  async function noCutover(){
    if(await db.collection('zoo_cutover').findOne({}, {projection:{_id:1},readConcern:{level:'majority'}}))fail('legacy-cutover-present');
    if(await db.collection('animal_transactions').findOne({}, {projection:{_id:1},readConcern:{level:'majority'}}))fail('legacy-v2-receipts-present');
  }
  async function claim(requested){
    if(held||typeof requested!=='string'||!/^[a-f0-9-]{36}$/.test(requested))fail('legacy-ticket-required');
    await noCutover();
    const r=await col.updateOne({_id:KEY,protocol:1,phase:'authorized',ticket:requested,instance:{$exists:false}},
      {$set:{phase:'running',instance,startedAt:new Date()}},{writeConcern:WC});
    if(r.matchedCount!==1)fail('legacy-writer-claim-refused');
    ticket=requested;held=true;
    // A failed post-claim check deliberately strands the ticket.
    await noCutover();
  }
  async function checkRunning(){
    if(!held)fail('legacy-writer-not-held');
    await noCutover();
    if(!await col.findOne({_id:KEY,protocol:1,phase:'running',ticket,instance},{readConcern:{level:'majority'}}))fail('legacy-writer-ownership-lost');
  }
  async function close(){
    if(!held)fail('legacy-writer-not-held');
    const r=await col.updateOne({_id:KEY,protocol:1,ticket,instance,phase:{$in:['running','closing']}},
      {$set:{phase:'closing'}},{writeConcern:WC});
    if(r.matchedCount!==1)fail('legacy-close-refused');
  }
  async function seal(){
    if(!held)fail('legacy-writer-not-held');
    const r=await col.updateOne({_id:KEY,protocol:1,ticket,instance,phase:'closing'},
      {$set:{phase:'sealed',sealedAt:new Date()}},{writeConcern:WC});
    if(r.matchedCount!==1)fail('legacy-seal-refused');
    held=false;
  }
  return {claim,checkRunning,close,seal};
}
module.exports={createWriterGuard,COLLECTION,KEY};
