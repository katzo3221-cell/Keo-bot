'use strict';
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {test}=require('node:test');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {runInNewContext}=require('node:vm');
const {setImmediate:tick}=require('node:timers/promises');
const {createLegacyDrain}=require('../../utils/legacyDrain');
const gate=()=>{let release;const p=new Promise(r=>{release=r});return {p,release};};
function fixture(){
  const b=createLegacyDrain();b.arm();const db=new EventEmitter();b.monitor(db);
  return {b,db};
}
function fakeCollector(){
  const c=new EventEmitter();c.ended=false;c.stop=()=>{if(!c.ended){c.ended=true;c.emit('end',[], 'finished');}};
  return c;
}
test('detached collector survives dispatch return and tracks settlement after end', async()=>{
  const {b}=fixture(),c=fakeCollector(),g=gate();
  await b.run('command',async()=>{
    b.createCollector({createMessageComponentCollector:()=>c},{});
    b.on(c,'collect',async()=>{c.stop();await g.p;});
    b.on(c,'end',async()=>{await g.p;});
  });
  b.close();
  assert.equal(b.status().counts.game,1);
  c.emit('collect',{});
  assert.equal((await b.drain({timeoutMs:0,pollMs:1})).safe,false);
  assert.equal(b.status().counts.settlement,1);
  assert.equal(b.status().counts.interaction,1);
  g.release();await tick();
  assert.equal((await b.drain({timeoutMs:20,pollMs:1})).safe,true);
});
test('new replay cannot be admitted during maintenance; existing callbacks can finish',async()=>{
  const {b}=fixture(),c=fakeCollector();let writes=0,replies=0;
  await b.run('command',()=>{b.createCollector({createMessageComponentCollector:()=>c},{},{newWork:true});b.on(c,'collect',()=>writes++);b.on(c,'end',()=>{});});
  b.close();c.emit('collect',{reply:async()=>{replies++;}});
  assert.equal(writes,0);assert.equal(replies,1);
  c.stop();assert.equal((await b.drain({timeoutMs:20,pollMs:1})).safe,true);
});
test('cancellation race does not release actual game promise',async()=>{
  const {b}=fixture(),g=gate();
  await b.run('command',()=>Promise.race([b.child('game',()=>g.p),Promise.resolve('cancelled')]));
  b.close();assert.equal(b.status().counts.game,1);
  assert.equal((await b.drain({timeoutMs:0,pollMs:1})).safe,false);
  g.release();await tick();
  assert.equal((await b.drain({timeoutMs:20,pollMs:1})).safe,true);
});
test('driver commands and write errors block safe shutdown; read census ignored',async()=>{
  const {b,db}=fixture();
  const e={commandName:'update',address:'local',connectionId:1,requestId:1};
  const g=gate(), root=b.run('command',()=>g.p);
  db.emit('commandStarted',e);b.close();g.release();await root;
  assert.equal((await b.drain({timeoutMs:0,pollMs:1})).safe,false);
  db.emit('commandSucceeded',{...e,reply:{ok:1}});
  // A read-only aggregation is not a writer.
  const read={...e,requestId:2,commandName:'aggregate',command:{pipeline:[{$count:'n'}]}};
  db.emit('commandStarted',read);db.emit('commandSucceeded',read);
  assert.equal((await b.drain({timeoutMs:20,pollMs:1})).safe,true);
  db.emit('commandStarted',{...e,requestId:3});
  db.emit('commandFailed',{...e,requestId:3});
  assert.equal(b.status().safe,false);
  assert.equal((await b.drain({timeoutMs:20,pollMs:1})).safe,false);
});
test('writeConcernError and escaped callback are fail closed',async()=>{
  const {b,db}=fixture();
  const e={commandName:'commitTransaction',address:'local',connectionId:1,requestId:1};
  db.emit('commandStarted',e);db.emit('commandSucceeded',{...e,reply:{writeConcernError:{code:64}}});
  b.close();assert.equal((await b.drain({timeoutMs:20,pollMs:1})).safe,false);
  const other=fixture().b;
  assert.throws(()=>other.child('database',()=>{}),/untracked-continuation/);
  other.close();assert.equal((await other.drain({timeoutMs:20,pollMs:1})).safe,false);
});
test('Discord async emitter waits for independently tracked collect/end callbacks',async()=>{
  const {AsyncEventEmitter}=require('@vladfrangu/async_event_emitter');
  const {b}=fixture(),c=new AsyncEventEmitter(),g=gate();
  await b.run('command',()=>{b.createCollector({createMessageComponentCollector:()=>c},{});
    b.on(c,'end',async()=>g.p);b.once(c,'end',async()=>g.p);});
  b.close();const emission=c.emit('end',[],'time');
  await tick();assert.equal(b.status().counts.settlement,2);
  assert.equal((await b.drain({timeoutMs:0,pollMs:1})).safe,false);
  g.release();await emission;await tick();
  assert.equal((await b.drain({timeoutMs:20,pollMs:1})).safe,true);
});
test('actual index owner gate blocks new commands and rules; shutdown drains existing game',async()=>{
  const b=createLegacyDrain(),db=new EventEmitter(),proc=new EventEmitter(),g=gate();
  let client,disconnected=false,destroyed=false,executions=0,ruleWrites=0,replies=[];
  class FakeClient extends EventEmitter {
    constructor(){super();client=this;this.ready=false;this.user={tag:'synthetic'};}
    async login(){this.ready=true;this.emit('clientReady');}
    isReady(){return this.ready;}
    async destroy(){destroyed=true;this.ready=false;}
  }
  proc.env={OWNER_ID:'owner',MONGO_URI:'synthetic-not-a-uri',DISCORD_TOKEN:'synthetic',LEGACY_WRITER_TICKET:'synthetic-ticket'};
  proc.exit=code=>{throw Error('unexpected exit '+code);};
  const users={init:async()=>{},countDocuments:async()=>0};
  const guardClient={db:()=>({}),close:async()=>{}};
  const guard={claim:async()=>{},checkRunning:async()=>{},close:async()=>{},seal:async()=>{assert.equal(disconnected,true);}};
  const mongoose={mongo:{MongoClient:class{async connect(){return guardClient;}}},connection:{readyState:1,getClient:()=>db},connect:async()=>{},disconnect:async()=>{disconnected=true;}};
  const commands=[{names:['test'],cooldown:1,execute:async()=>{executions++;await g.p;}}];
  const mocks={
    'dotenv':{config(){}}, 'fs':{readdirSync:()=>[{name:'mock.js',isDirectory:()=>false,isFile:()=>true}]},
    'path':require('node:path'), 'http':{createServer:()=>({listen(){return this;},close(){}})},mongoose,
    'discord.js':{Client:FakeClient,GatewayIntentBits:{},Partials:{}},
    './models/User':{User:users,getUser:async()=>({lang:'en'})},
    './utils/authorization':{AUTH_COMMANDS:[],isAuthorized:()=>true,sendRules:async()=>{},handleRulesInteraction:async()=>{ruleWrites++;}},
    './utils/helpers':{isOwner:id=>id==='owner'}, './utils/i18n':{L:(_a,_b,c)=>c,setLangCache(){}},
    './utils/gamblingState':{activeGambling:{has:()=>false},processingUsers:new Set()},
    './utils/skmSessions':{registerDeletionHandlers(){}}, './utils/legacyDrain':{bridge:b}, './utils/legacyWriterGuard':{createWriterGuard:()=>guard},
    './models/LuckEvent':{init:async()=>{},removeLegacyExpiryIndex:async()=>{}}
  };
  const req=p=>p.endsWith('/commands/mock.js')?commands:(Object.hasOwn(mocks,p)?mocks[p]:(()=>{throw Error('unexpected require '+p)})());
  runInNewContext(readFileSync(resolve(__dirname,'../../index.js'),'utf8'),{
    require:req,__dirname:'/fixture',process:proc,console:{info(){},log(){},error(){}},setTimeout,clearTimeout
  });
  await tick();assert.equal(client.ready,true);
  const msg=(id,content)=>({author:{id,username:id,bot:false},content,reply:async value=>{replies.push(value);}});
  client.emit('messageCreate',msg('player','ktest'));await tick();assert.equal(executions,1);
  client.emit('messageCreate',msg('stranger','kmaintenance drain'));await tick();assert.equal(b.status().phase,'open');
  client.emit('messageCreate',msg('owner','kmaintenance drain'));await tick();assert.equal(b.status().phase,'closing');
  client.emit('messageCreate',msg('player2','ktest'));client.emit('interactionCreate',{isButton:()=>true,customId:'keo_rules:1:x:accept',reply:async v=>replies.push(v)});await tick();
  assert.equal(executions,1);assert.equal(ruleWrites,0);assert.ok(replies.some(x=>typeof x==='string'&&x.includes('Maintenance in progress')));
  g.release();
  for(let n=0;n<100&&b.status().phase!=='drained';n++)await new Promise(r=>setTimeout(r,5));
  for(let n=0;n<100&&!replies.some(x=>typeof x==='string'&&x.includes('"readyForStop":true'));n++)await new Promise(r=>setTimeout(r,5));
  assert.ok(replies.some(x=>typeof x==='string'&&x.includes('"readyForStop":true')));
  proc.emit('SIGTERM');
  for(let n=0;n<100&&!disconnected;n++)await new Promise(r=>setTimeout(r,5));
  assert.equal(destroyed,true);assert.equal(disconnected,true);
});
