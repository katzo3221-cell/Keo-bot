const { isAuthorized, authorizationRequired } = require('../../utils/authorization');
const { EmbedBuilder } = require('discord.js');
const { User,getUser } = require('../../models/User');
const LuckEvent = require('../../models/LuckEvent');
const { getLuck,signed,COOLDOWN_MS } = require('../../utils/luck');
const { enabled: zooV2Enabled } = require('../../utils/zoo/migration');
const { L } = require('../../utils/i18n');
const mention = id=>`<@${id}>`;
const noPing = {parse:[],repliedUser:false};
function effectText(v){return `${v>0?'+':''}${(v*100).toFixed(1)}%`;}
function timeLeft(ms){const sec=Math.ceil(Math.max(0,ms)/1000);return `${Math.floor(sec/60)}m ${sec%60}s`;}
function action(delta){return {names:[delta>0?'pray':'curse'],async execute(message,args,user){
  const actorId=message.author.id;
  const target=message.mentions.users.first() || message.author;
  if (delta<0 && args.length===1 && ['on','off'].includes(args[0].toLowerCase())) {
    const enabled=args[0].toLowerCase()==='on';
    await User.updateOne({userId:actorId},{$set:{curseEnabled:enabled}});
    return message.reply({content:L(user,`အခြားသူများ၏ Curse: ${enabled?'ON':'OFF'}`,`Curses from others: ${enabled?'ON':'OFF'}`),allowedMentions:noPing});
  }
  if (args.length && (!message.mentions.users.first() || args.length!==1)) return message.reply(delta>0?'Usage: `kpray [@user]`':'Usage: `kcurse [@user]` or `kcurse on/off`');
  if (target.bot) return message.reply(L(user,'❌ Bot များအတွက် မရပါ။','❌ Bots cannot receive luck.'));
  const now=Date.now();
  if (Number(user.lastLuckActionAt||0)+COOLDOWN_MS>now) return message.reply(L(user,'⏳ Pray/Curse cooldown: ','⏳ Pray/Curse cooldown: ')+timeLeft(Number(user.lastLuckActionAt)+COOLDOWN_MS-now));
  // Ensure the target exists outside the transaction. No effect is granted until commit.
  if (target.id!==actorId) {
    const targetUser = await getUser(target.id,target.username);
    if (!isAuthorized(targetUser)) return message.reply(authorizationRequired(user));
  }
  let result;
  try {
    result=await User.db.transaction(async session=>{
      const actor=await User.findOne({userId:actorId}).session(session);
      const recipient=target.id===actorId?actor:await User.findOne({userId:target.id}).session(session);
      if (!actor || !recipient || actor.isBanned || recipient.isBanned) return {error:'unavailable'};
      if (delta<0 && actorId!==target.id && recipient.curseEnabled===false) return {error:'optout'};
      const remain=Number(actor.lastLuckActionAt||0)+COOLDOWN_MS-now;
      if (remain>0) return {error:'cooldown',remain};
      // Write actor and event in one transaction; simultaneous actions conflict and retry.
      actor.lastLuckActionAt=now;
      if (actorId===target.id) actor.luckRevision=(actor.luckRevision||0)+1;
      await actor.save({session});
      if (actorId!==target.id) { recipient.luckRevision=(recipient.luckRevision||0)+1; await recipient.save({session}); }
      const before=await getLuck(target.id,session,{at:new Date(now)});
      await LuckEvent.create([{actorId,targetId:target.id,delta,...(zooV2Enabled()?{expiresAt:new Date(now+86400000)}:{})}],{session});
      return {before:before.net,after:before.net+delta};
    });
  } catch(err){console.error('[Luck] Transaction:',err);return message.reply(L(user,'⚠️ Luck update အတည်မပြုနိုင်ပါ။ `kluck` ဖြင့်စစ်ပါ။','⚠️ Luck update not confirmed. Check `kluck`.'));}
  if(result.error) return message.reply(result.error==='cooldown'?`⏳ Pray/Curse cooldown: ${timeLeft(result.remain)}`:result.error==='optout'?L(user,'❌ Curse လက်မခံပါ။','❌ This player disabled curses from others.'):L(user,'❌ ကစားသူ အသုံးပြုခွင့်မရှိပါ။','❌ Player unavailable.'));
  const embed=new EmbedBuilder().setColor(delta>0?'#F1C40F':'#9333EA').setTitle(delta>0?'🙏 Divine Prayer':'🔮 Shadow Curse')
    .setDescription(`${mention(actorId)} ${delta>0?'prayed for':'cursed'} ${target.id===actorId?'themselves':mention(target.id)}!\n\n🍀 **Luck: ${signed(result.before)} → ${signed(result.after)}**`)
    .setFooter({text:`${zooV2Enabled()?'Each stack lasts 24h':'No expiry'} • Shared cooldown: 10m • Free`});
  return message.reply({embeds:[embed],allowedMentions:noPing});
}};}
module.exports=[action(1),action(-1),{names:['luck'],async execute(message,args,user){
  const target=message.mentions.users.first()||message.author;
  if(target.bot) return message.reply('Bots do not have luck.');
  const v=await getLuck(target.id);
  const embed=new EmbedBuilder().setColor('#7C5CFF').setTitle(`🍀 ${target.username} • Luck`)
    .setDescription(`🙏 Prayers: **${v.prays}**\n🔮 Curses: **${v.curses}**\n✨ Net luck: **${signed(v.net)}**\n🌿 Hunting weight: **${effectText(v.effect)}**`)
    .setFooter({text:`${zooV2Enabled()?'Each stack lasts 24h':'No expiry'} • Shared cooldown: 10m`});
  return message.reply({embeds:[embed],allowedMentions:noPing});
}},{names:['cd','cooldown','cooldowns'],async execute(message,args,user){
  const now=Date.now();
  const line=(name,last,cd)=>{const remain=Math.max(0,Number(last||0)+cd-now);return `${name}: **${remain?timeLeft(remain):'Ready'}**`;};
  return message.reply({embeds:[new EmbedBuilder().setColor('#7C5CFF').setTitle('⏳ Cooldowns').setDescription([line('🙏 Pray / Curse',user.lastLuckActionAt,COOLDOWN_MS),line('🎁 Daily',user.lastDaily,86400000),line('💼 Work',user.lastWork,1800000)].join('\n'))]});
}}];
