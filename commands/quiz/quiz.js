const { bridge: legacyDrain } = require('../../utils/legacyDrain');
'use strict';
const {randomUUID}=require('node:crypto');
const {PermissionsBitField}=require('discord.js');
const {User}=require('../../models/User');
const {isOwner}=require('../../utils/helpers');
const {L}=require('../../utils/i18n');
const {activeGambling,processingUsers,validateBet,getMaxBet}=require('../../utils/gamblingState');
const bank=require('../../utils/quizBank');
const store=require('../../utils/quizStore');
const MAX_ROUNDS=6, MAX_EVENT=10;
let running=0;
// Single-process guild lock covers lobby, questions and settlement, not a calendar day.
const activeEventGuilds=new Set();
const fmt=n=>Number(n).toLocaleString('en-US');
const button=(id,label,style=1)=>({type:2,custom_id:id,label,style});
const row=(...components)=>({type:1,components});
const payload=(title,description,components=[],color=0x5865f2,footer)=>({embeds:[{title,description,color,...(footer?{footer:{text:footer}}:{})}],components,allowedMentions:{parse:[]}});
// Long-running quizzes may outlive a deleted or inaccessible command message.
async function safeReply(message,data){
  try{return await message.reply(data);}
  catch(error){
    const missingReference=Number(error?.code)===50035&&
      (error.rawError?.errors?.message_reference||String(error.message).includes('MESSAGE_REFERENCE_UNKNOWN_MESSAGE'));
    if(Number(error?.code)!==10008&&!missingReference)throw error;
    return message.channel.send(data);
  }
}
const tell=(message,title,desc,color)=>safeReply(message,payload(title,desc,[],color));
const clean=s=>String(s).replace(/[\u0000-\u001f\u007f]/g,' ').replace(/([*_~|\\\x60])/g,'\\$1');
function collect(msg,ids,allowed,ms){
  const results=new Map();
  return new Promise(resolve=>{
    const collector=legacyDrain.createCollector(msg, {time:ms,filter:i=>allowed.includes(i.customId)});
    legacyDrain.on(collector, 'collect',i=>{
      if(!ids.includes(i.user.id)){void i.reply({content:'This quiz is not yours.',flags:64}).catch(()=>{});return;}
      if(results.has(i.user.id)){void i.reply({content:'Answer already locked.',flags:64}).catch(()=>{});return;}
      results.set(i.user.id,i.customId);
      void i.deferUpdate().catch(()=>{});
      if(results.size===ids.length)collector.stop('complete');
    });
    legacyDrain.once(collector, 'end',()=>resolve(results));
  });
}
async function chooseQuestion(ids,lang,category,level){
  for(let attempt=0;attempt<3;attempt++){
    const q=await bank.pick({lang,category,level,unseen:list=>store.unseen(ids,list)});
    if(!q)return null;
    if(await store.reserve(ids,q))return q;
  }
  return null;
}
async function ask(message,ids,user,q,heading,extra=''){
  const seconds=bank.TIMES[bank.LEVELS.indexOf(q.level)];
  const body='**'+clean(q.text)+'**\n\n'+q.options.map((x,i)=>'**'+String.fromCharCode(65+i)+'.** '+clean(x)).join('\n')+'\n\n⏳ '+seconds+'s • '+q.category+' • '+q.level+(extra?'\n'+extra:'');
  const footer=q.source==='opentdb'?'Open Trivia DB • CC BY-SA 4.0 • opentdb.com':'KEO • Local questions';
  const msg=await message.channel.send(payload(heading,body,[row(...[0,1,2,3].map(i=>button('quiz_'+i,String.fromCharCode(65+i))))],0x5865f2,footer));
  const answers=await collect(msg,ids,['quiz_0','quiz_1','quiz_2','quiz_3'],seconds*1000);
  const results=new Map(ids.map(uid=>[uid,answers.get(uid)==='quiz_'+q.answer]));
  const label=String.fromCharCode(65+q.answer)+'. '+clean(q.options[q.answer]);
  await msg.edit(payload(heading,body+'\n\n✅ '+L(user,'အဖြေမှန်','Correct answer')+': **'+label+'**',[],0x23a559,footer)).catch(()=>{});
  return results;
}
async function step(message,ids,user,runId,n,category='random',level=null,reward=false,heading='🧠 KEO QUIZ',extra=''){
  const q=await chooseQuestion(ids,user.lang==='en'?'en':'mm',category,level);
  if(!q)return null;
  const result=await ask(message,ids,user,q,heading,extra);
  let paid=0;
  for(const uid of ids){
    const correct=result.get(uid);
    const p=await store.answer(runId+':'+n+':'+uid,uid,correct,reward&&correct?bank.REWARDS[bank.LEVELS.indexOf(q.level)]:0);
    paid+=p||0;
  }
  return {result,paid};
}
async function solo(message,user,category,level,id){
  const uid=user.userId;
  if(!await store.gate(uid,'solo'))return tell(message,'🧠 Quiz',L(user,'မေးခွန်းတစ်ခုလျှင် ၃၀ စက္ကန့် ခြားပါ။','One question every 30 seconds.'));
  const s=await step(message,[uid],user,id,1,category,level,true);
  if(!s)return tell(message,'🧠 Quiz',L(user,'မဖြေဖူးသေးသော မေးခွန်း မရှိတော့ပါ။','No unseen question is available for these settings.'));
  return tell(message,s.result.get(uid)?'✅ Correct':'❌ Incorrect',L(user,'ရရှိသောဆု','Reward')+': **'+fmt(s.paid)+' coins**',s.result.get(uid)?0x23a559:0xda373c);
}
async function tournament(message,user,id){
  const uid=user.userId;
  if(!await store.gate(uid,'tournament'))return tell(message,'🏆 Tournament','Tournament already attempted today.');
  for(let i=0;i<10;i++){
    const level=bank.LEVELS[Math.floor(i/2)];
    const s=await step(message,[uid],user,id,i,'random',level,false,'🏆 Tournament • '+(i+1)+'/10','Next reward: '+fmt(bank.LADDER[i])+' coins');
    if(!s){
      // Running out of unseen questions is not a wrong answer.
      const amount=i?bank.LADDER[i-1]:0;
      if(amount) await store.award(id+':final',[[uid,amount]]);
      return tell(message,'🏆 Tournament','No unseen question available. Run ended. Reward: '+fmt(amount)+' coins.');
    }
    if(!s.result.get(uid))return tell(message,'❌ Tournament Over',L(user,'စုထားသော ဆုအားလုံး ဆုံးရှုံးပါသည်။ Account coins မဖြတ်ပါ။','All pending rewards lost. Your existing balance is unchanged.'),0xda373c);
    const amount=bank.LADDER[i];
    if(i===9){
      const ok=await store.award(id+':final',[[uid,amount]]);
      return tell(message,'🏆 Tournament Complete',ok?'**+'+fmt(amount)+' coins**':'Reward already processed.',0x23a559);
    }
    const msg=await message.channel.send(payload('🏆 Stage '+(i+1)+' cleared','Current reward: **'+fmt(amount)+'**\nNext: **'+fmt(bank.LADDER[i+1])+'**\nWrong answer or decision timeout loses the pending reward.',[row(button('cash','Cash Out',3),button('continue','Continue',1))]));
    const choices=await collect(msg,[uid],['cash','continue'],20000);
    const choice=choices.get(uid);
    await msg.edit(payload('🏆 Tournament',choice==='cash'?'Cash out selected.':choice==='continue'?'Continuing.':'Decision timed out.')).catch(()=>{});
    if(choice==='cash'){
      const ok=await store.award(id+':final',[[uid,amount]]);
      return tell(message,'💰 Cash Out',ok?'**+'+fmt(amount)+' coins**':'Reward already processed.',0x23a559);
    }
    if(choice!=='continue')return tell(message,'❌ Tournament Over','Decision timed out. Pending rewards lost.',0xda373c);
  }
}
async function daily(message,user,id){
  const uid=user.userId;
  if(!await store.gate(uid,'daily'))return tell(message,'📅 Daily Quiz',L(user,'ယနေ့ ဖြေပြီးပါပြီ။','Daily quiz already attempted today.'));
  let score=0;
  for(let i=0;i<5;i++){
    const s=await step(message,[uid],user,id,i,'random',null,false,'📅 Daily • '+(i+1)+'/5');
    if(!s)return tell(message,'📅 Daily Quiz','No unseen question available. Challenge cancelled without a payout.');
    if(s.result.get(uid))score++;
  }
  const amount=score*2000;
  const ok=await store.award(id+':final',[[uid,amount]]);
  return tell(message,'📅 Daily Result',score+'/5 • '+(ok?'+'+fmt(amount)+' coins':'Reward already processed.'),0x23a559);
}
async function pvp(message,user,id,opponent,raw,tokens){
  const uid=user.userId,oid=opponent.id;
  if(uid===oid||opponent.bot)return tell(message,'⚔️ Quiz Battle','Choose another human player.');
  const v=validateBet(raw,user.balance,'Kquiz @user <bet>',user,2);
  if(v.error||v.bet<100)return tell(message,'⚔️ Quiz Battle',v.error||'Minimum wager: 100 virtual coins.');
  const bet=v.bet;
  const eligible=async()=>{const a=await store.eligible(uid),b=await store.eligible(oid);return [a,b].every(u=>bet<=getMaxBet(u)&&u.balance>=bet&&u.balance<=Number.MAX_SAFE_INTEGER-bet);};
  if(!await eligible())return tell(message,'⚔️ Quiz Battle','Both players must meet their own wager limit and balance requirements.');
  const invite=await safeReply(message,payload('⚔️ Quiz Battle',clean(message.author.username)+' vs '+clean(opponent.username)+'\nBet: **'+fmt(bet)+' coins each**\n5 questions • Draw: no transfer • Accept within 30s',[row(button('accept','Accept',3),button('decline','Decline',4))]));
  const choice=(await collect(invite,[oid],['accept','decline'],30000)).get(oid);
  await invite.edit(payload('⚔️ Quiz Battle',choice==='accept'?'Challenge accepted.':'Challenge declined or expired.')).catch(()=>{});
  if(choice!=='accept')return;
  if(processingUsers.has(oid)||activeGambling.has(oid))return tell(message,'⚔️ Quiz Battle','Opponent is busy.');
  const token=activeGambling.acquire(oid);
  if(!token)return tell(message,'⚔️ Quiz Battle','Opponent is busy.');
  tokens.set(oid,token);
  if(!await eligible())return tell(message,'⚔️ Quiz Battle','Wager no longer eligible.');
  const scores=new Map([[uid,0],[oid,0]]);
  for(let i=0;i<5;i++){
    const s=await step(message,[uid,oid],user,id,i,'random',null,false,'⚔️ Quiz Battle • '+(i+1)+'/5','Score: '+scores.get(uid)+' – '+scores.get(oid));
    if(!s)return tell(message,'⚔️ Quiz Battle','No common unseen question. Match cancelled; no coins transferred.');
    for(const [player,correct] of s.result)if(correct)scores.set(player,scores.get(player)+1);
  }
  const win=bank.winner(scores), score=scores.get(uid)+' – '+scores.get(oid);
  if(!win)return tell(message,'🤝 Draw',score+'\nNo coins transferred.',0x95a5a6);
  const ok=await store.settlePvp(id+':final',win,win===uid?oid:uid,bet);
  const name=win===uid?message.author.username:opponent.username;
  return tell(message,'🏆 Quiz Winner',score+'\n**'+clean(name)+'** • '+(ok?'+'+fmt(bet)+' coins':'Already settled.'),0x23a559);
}
async function event(message,user,id,tokens){
  if(!message.guild||!(isOwner(message.author.id)||message.member?.permissions?.has(PermissionsBitField.Flags.ManageGuild)))return tell(message,'🎉 Server Quiz','Only server managers or the bot owner may start an event.');
  const guildId=message.guild.id;
  if(activeEventGuilds.has(guildId))return tell(message,'🎉 Server Quiz','A server quiz event is already active.');
  activeEventGuilds.add(guildId);
  try{return await runEvent(message,user,id,tokens);}
  finally{activeEventGuilds.delete(guildId);}
}
async function runEvent(message,user,id,tokens){
  const players=new Set([user.userId]), pending=new Set();
  const lobby=await safeReply(message,payload('🎉 Server Quiz','Join within 30s • up to 10 players • 10 questions • Free entry • One active event per server • One reward per player per Myanmar day',[row(button('join','Join',3))]));
  await new Promise(resolve=>{
    const collector=legacyDrain.createCollector(lobby, {time:30000,filter:i=>i.customId==='join'&&!i.user.bot});
    let ended=false;
    legacyDrain.on(collector, 'collect',i=>{
      const uid=i.user.id;
      if(players.has(uid)||tokens.has(uid)||tokens.size>=MAX_EVENT||processingUsers.has(uid)||activeGambling.has(uid)){
        void i.reply({content:'Already joined, busy, or lobby full.',flags:64}).catch(()=>{});return;
      }
      const token=activeGambling.acquire(uid);
      if(!token)return void i.reply({content:'Busy.',flags:64}).catch(()=>{});
      tokens.set(uid,token);
      const task=(async()=>{
        try{
          await i.deferReply({flags:64});
          await store.eligible(uid);
          if(ended)throw Error('Lobby closed');
          players.add(uid);
          await i.editReply('Joined!').catch(()=>{});
          if(players.size===MAX_EVENT)collector.stop('full');
        }catch{
          players.delete(uid);tokens.delete(uid);activeGambling.release(uid,token);
          await i.editReply('Unable to join.').catch(()=>{});
        }
      })();
      pending.add(task);return task.finally(()=>pending.delete(task));
    });
    legacyDrain.once(collector, 'end',async()=>{ended=true;await Promise.allSettled([...pending]);resolve();});
  });
  await lobby.edit(payload('🎉 Server Quiz','Lobby closed • '+players.size+' players')).catch(()=>{});
  if(players.size<2)return tell(message,'🎉 Server Quiz','At least two players required.');
  const ids=[...players],scores=new Map(ids.map(uid=>[uid,0]));
  for(let i=0;i<10;i++){
    const s=await step(message,ids,user,id,i,'random',null,false,'🎉 Server Quiz • '+(i+1)+'/10');
    if(!s)return tell(message,'🎉 Server Quiz','No common unseen question. Event cancelled without payouts.');
    for(const [uid,correct] of s.result)if(correct)scores.set(uid,scores.get(uid)+1);
  }
  const ranked=[...scores.entries()].sort((a,b)=>b[1]-a[1]);
  const prizes=[50000,25000,10000], payouts=[];
  for(let i=0;i<ranked.length;){
    let j=i+1;while(j<ranked.length&&ranked[j][1]===ranked[i][1])j++;
    const pool=prizes.slice(i,j).reduce((a,b)=>a+b,0), share=Math.floor(pool/(j-i));
    if(share>0&&ranked[i][1]>0)for(let k=i;k<j;k++)payouts.push([ranked[k][0],share]);
    i=j;
  }
  const paid=await store.awardEvent(id+':final',payouts);
  const actual=new Map(paid||[]);
  const proposed=new Map(payouts);
  return message.channel.send(payload('🏆 Server Quiz Results',ranked.map(([uid,score],i)=>
    (i+1)+'. <@'+uid+'> — '+score+'/10'+(paid===null?' • Already settled':
      ' • '+fmt(actual.get(uid)||0)+' coins'+(proposed.has(uid)&&!actual.has(uid)?' (daily event reward already claimed)':'')))
    .join('\n'),[],0x23a559));
}
const HELP='Kquiz [category] [difficulty] • 30s\nKquiz tournament • 10 stages\nKquiz @user <bet> • 5 questions\nKquiz daily • 5 questions\nKquiz event • manager only\nKquiz categories • Kquiz stats • Kquiz top';
module.exports=[{names:['quiz'],cooldown:3000,async execute(message,args,user){
  const mode=(args[0]||'random').toLowerCase(), uid=message.author.id;
  const opponent=message.mentions.users.first();
  if(!opponent&&mode==='help')return tell(message,'🧠 Quiz Help',HELP);
  if(!opponent&&mode==='categories')return tell(message,'📚 Quiz Categories',bank.CATEGORIES.join(' • ')+'\n\nDifficulty: '+bank.LEVELS.join(' • '));
  try { await store.init(); } catch(err) {
    console.error('[Quiz] database initialization:',err);
    return tell(message,'⚠️ Quiz',L(user,'Quiz စနစ် ယာယီအသုံးပြု၍မရပါ။','Quiz is temporarily unavailable.'),0xda373c);
  }
  if(!opponent&&mode==='stats'){
    const p=await store.profile(uid)||{};
    return tell(message,'📊 Quiz Stats','Answered: '+(p.answered||0)+'\nCorrect: '+(p.correct||0)+'\nAccuracy: '+(p.answered?Math.round(100*(p.correct||0)/p.answered):0)+'%\nBest streak: '+(p.bestStreak||0)+'\nPvP wins/losses: '+(p.pvpWins||0)+' / '+(p.pvpLosses||0)+'\nFree rewards: '+fmt(p.earned||0));
  }
  if(!opponent&&mode==='top'){
    const profiles=await store.top();
    const visible=await User.find({userId:{$in:profiles.map(x=>x._id)},isBanned:{$ne:true},isHiddenTop:{$ne:true}}).select('userId username').lean();
    const names=new Map(visible.map(x=>[x.userId,x.username]));
    const list=profiles.filter(x=>names.has(x._id)).slice(0,10);
    return tell(message,'🥇 Quiz Leaderboard',list.map((x,i)=>(i+1)+'. '+clean(names.get(x._id))+' — '+x.correct+' correct').join('\n')||'No scores yet.');
  }
  const category=bank.CATEGORIES.includes(mode)?mode:'random';
  const level=bank.LEVELS.includes(mode)?mode:(args[1]||'').toLowerCase()||null;
  if(!opponent&&!['random','tournament','daily','event',...bank.CATEGORIES,...bank.LEVELS].includes(mode))return tell(message,'🧠 Quiz Help',HELP);
  if(!opponent&&level&&!bank.LEVELS.includes(level))return tell(message,'🧠 Quiz Help',HELP);
  if(running>=MAX_ROUNDS)return tell(message,'🧠 Quiz','Quiz service is busy.');
  const token=activeGambling.acquire(uid);
  if(!token)return tell(message,'🧠 Quiz','Another game is active.');
  const tokens=new Map([[uid,token]]),id=randomUUID();
  running++;
  try{
    if(opponent)return await pvp(message,user,id,opponent,args.find(a=>!a.startsWith('<@')),tokens);
    if(mode==='tournament')return await tournament(message,user,id);
    if(mode==='daily')return await daily(message,user,id);
    if(mode==='event')return await event(message,user,id,tokens);
    return await solo(message,user,category,level,id);
  }catch(e){
    console.error('[Quiz]',e);
    return tell(message,'⚠️ Quiz',L(user,'ပွဲရလဒ် အတည်မပြုနိုင်ပါ။ Balance ကို စစ်ပါ။','Quiz interrupted. Check your balance before retrying.'),0xda373c).catch(()=>{});
  }finally{
    for(const [player,t] of tokens)activeGambling.release(player,t);
    running--;
  }
}}];
