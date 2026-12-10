const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const { User, getUser } = require('../models/User');
const { L, setLangCache } = require('./i18n');
const { isOwner } = require('./helpers');

const RULES_VERSION = 1;
const STARTER_COINS = 50000;
const AUTH_COMMANDS = ['start', 'rules', 'authorize', 'auth'];
const PREFIX = 'keo_rules:';
const NO_MENTIONS = { parse: [], repliedUser: false };
const EPHEMERAL = MessageFlags?.Ephemeral ?? 64;

function isAuthorized(user) {
  return Boolean(user && Number(user.rulesAcceptedVersion || 0) >= RULES_VERSION);
}

function authorizationRequired(user) {
  return L(user,
    '🔒 ထိုကစားသမားသည် `kauth` ဖြင့် စည်းမျဉ်းများကို အရင်လက်ခံရပါမည်။',
    '🔒 That player must accept the rules using `kauth` first.');
}

function pendingFilter(userId) {
  return {
    userId,
    $or: [{ rulesAcceptedVersion: { $lt: RULES_VERSION } }, { rulesAcceptedVersion: { $exists: false } }],
    ...(isOwner(userId) ? {} : { isBanned: { $ne: true } }),
  };
}

function button(userId, action, label, style) {
  return new ButtonBuilder().setCustomId(`${PREFIX}${RULES_VERSION}:${userId}:${action}`).setLabel(label).setStyle(style);
}

function languagePayload(user, userId) {
  const embed = new EmbedBuilder()
    .setColor('#7C5CFF')
    .setTitle('✦ KEO • Choose Language / ဘာသာစကားရွေးပါ')
    .setDescription([
      '🇲🇲 မြန်မာ — စည်းမျဉ်းများကို မြန်မာလို ဖတ်ရန်',
      '🇬🇧 English — Read the rules in English',
      '',
      user.starterGrantPending === true ? '🎁 **50,000 coins** • Starter reward / စတင်ဆု' : '🔐 Existing player / ကစားသမားဟောင်း',
      '1 / 2 • Language / ဘာသာစကား',
    ].join('\n'))
    .setFooter({ text: 'KEO • Player Authorization' });
  const row = new ActionRowBuilder().addComponents(
    button(userId, 'lang-mm', '🇲🇲 မြန်မာ', ButtonStyle.Primary),
    button(userId, 'lang-en', '🇬🇧 English', ButtonStyle.Primary),
  );
  return { embeds: [embed], components: [row], allowedMentions: NO_MENTIONS };
}

function rulesPayload(user, userId) {
  const accepted = isAuthorized(user);
  const bonus = user.starterGrantPending === true;
  const lang = user.lang === 'en' ? 'en' : 'mm';
  const t = (mm, en) => L(lang, mm, en);
  const embed = new EmbedBuilder()
    .setColor(accepted ? '#2ECC71' : '#7C5CFF')
    .setTitle(t('✦ KEO • ကစားခွင့် အတည်ပြုရန်', '✦ KEO • Player Authorization'))
    .setDescription([
      t('Keo မှ ကြိုဆိုပါတယ်! မကစားမီ အောက်ပါ စည်းမျဉ်းများကို ဖတ်ရှုပေးပါ။', 'Welcome to Keo! Read and accept these rules before playing.'),
      '',
      t('**📜 စည်းမျဉ်းများ**', '**📜 Game Rules**'),
      t('**1.** Bug အသုံးချခြင်း၊ cheat နှင့် self-bot အသုံးပြုခြင်း မပြုရ။', '**1.** No exploits, cheats or self-bot automation.'),
      t('**2.** အကောင့်အများအပြားဖြင့် စတင်ဆု ထပ်မံရယူခြင်း မပြုရ။', '**2.** No alternate-account starter reward farming.'),
      t('**3.** Spam၊ လိမ်လည်ခြင်းနှင့် အခြားသူများကို နှောင့်ယှက်ခြင်း မပြုရ။', '**3.** No spam, scams or harassment.'),
      t('**4.** Discord နှင့် Server စည်းမျဉ်းများကို လိုက်နာပြီး ပြဿနာများကို Admin ထံ သတင်းပို့ပါ။', '**4.** Follow Discord and server rules. Report issues to an admin.'),
      '',
      accepted ? t('✅ စည်းမျဉ်းလက်ခံပြီးပါပြီ။', '✅ Authorized.') : bonus ? t('🎁 စတင်ကစားသူဆု: **50,000 coins** (တစ်ကြိမ်သာ)', '🎁 New Player Starter Reward: **50,000 coins** (once)') : t('🔐 ကစားသမားဟောင်း: မူလလက်ကျန်ငွေ မပြောင်းပါ။', '🔐 Existing player: your balance is preserved.'),
      accepted ? t('Command များအတွက် `khelp` ရိုက်ပါ။', 'Use `khelp` to see commands.') : t('စည်းမျဉ်းများကို ဖတ်ပြီး သဘောတူပါက လက်ခံမည်ကို နှိပ်ပါ။', 'By accepting, you confirm that you have read and agree to the rules.'),
    ].join('\n'))
    .setFooter({ text: `KEO • Rules v${RULES_VERSION} • ${accepted ? t('အတည်ပြုပြီး', 'Authorized') : '2 / 2'}` });
  const components = accepted ? [] : [new ActionRowBuilder().addComponents(
    button(userId, `accept-${lang}`, t('လက်ခံမည်', 'I agree'), ButtonStyle.Success),
    button(userId, `decline-${lang}`, t('မလက်ခံပါ', 'Decline'), ButtonStyle.Secondary),
    button(userId, 'language', t('ဘာသာစကား', 'Language'), ButtonStyle.Secondary),
  )];
  return { embeds: [embed], components, allowedMentions: NO_MENTIONS };
}

function sendRules(message, user) {
  return message.reply(isAuthorized(user) ? rulesPayload(user, message.author.id) : languagePayload(user, message.author.id));
}

// Atomic acceptance and one-time reward, including the language shown on the accepted rules.
async function acceptRules(userId, lang) {
  const eligible = pendingFilter(userId);
  const now = new Date();
  const setAccepted = { rulesAcceptedVersion: RULES_VERSION, rulesAcceptedAt: now };
  if (lang === 'en' || lang === 'mm') setAccepted.lang = lang;
  const granted = await User.updateOne({
    ...eligible,
    starterGrantPending: true,
    starterGrantClaimedAt: null,
    balance: { $gte: 0, $lte: Number.MAX_SAFE_INTEGER - STARTER_COINS },
  }, {
    $inc: { balance: STARTER_COINS },
    $set: { ...setAccepted, starterGrantPending: false, starterGrantClaimedAt: now },
  });
  if (granted.matchedCount === 1) return 'granted';
  const accepted = await User.updateOne({ ...eligible, starterGrantPending: { $ne: true } }, { $set: setAccepted });
  if (accepted.matchedCount === 1) return 'accepted';
  const current = await User.findOne({ userId }).select('rulesAcceptedVersion isBanned').lean();
  if (!current || (current.isBanned && !isOwner(userId))) return 'unavailable';
  return isAuthorized(current) ? 'already' : 'unavailable';
}

async function handleRulesInteraction(i) {
  if (!i.isButton() || !i.customId.startsWith(PREFIX)) return;
  const payload = i.customId.slice(PREFIX.length);
const [version, ownerId, ...actionParts] = payload.split(':');
const action = actionParts.join(':');

const reply = content => i.reply({
  content,
  flags: EPHEMERAL,
  allowedMentions: NO_MENTIONS
});

if (!ownerId || ownerId !== String(i.user.id)) {
  console.error('[Authorization] OWNER MISMATCH:', {
    buttonOwner: ownerId,
    clickedUser: i.user.id,
    username: i.user.username,
    customId: i.customId
  });

  return reply(
    '🔒 Authorization owner mismatch. Please use `kauth` again.'
  );
}
 if (version !== String(RULES_VERSION)) return reply('🔄 Rules were updated. Use `kauth` again.');
  if (['lang-mm', 'lang-en', 'language'].includes(action)) {
    await i.deferUpdate();
    try {
      const lang = action === 'language' ? null : action.slice(5);
      const current = lang
        ? await User.findOneAndUpdate(pendingFilter(ownerId), { $set: { lang } }, { new: true }).lean()
        : await User.findOne(pendingFilter(ownerId)).lean();
      if (!current) return i.followUp({ content: '🔄 Use `kauth` to refresh your authorization status.', flags: EPHEMERAL, allowedMentions: NO_MENTIONS });
      if (lang) setLangCache(ownerId, current.lang);
      return await i.editReply(lang ? rulesPayload(current, ownerId) : languagePayload(current, ownerId));
    } catch (err) {
      console.error('[Authorization] language selection error:', err);
      return i.followUp({ content: '⚠️ Language selection failed. Use `kauth` again.', flags: EPHEMERAL, allowedMentions: NO_MENTIONS });
    }
  }
  const match = /^(accept|decline)-(mm|en)$/.exec(action || '');
  if (!match) return reply('🔄 Please open `kauth` again to choose your language.');
  const [, choice, lang] = match;
  const t = (mm, en) => L(lang, mm, en);
  if (choice === 'decline') {
    return reply(t('🚫 စည်းမျဉ်းလက်ခံမှ ကစားနိုင်ပါမည်။ `kauth` ဖြင့် ပြန်လုပ်နိုင်ပါသည်။', '🚫 You must accept the rules before playing. Use `kauth` later.'));
  }
  await i.deferReply({ flags: EPHEMERAL });
  let result;
  try {
    result = await acceptRules(ownerId, lang);
  } catch (err) {
    console.error('[Authorization] acceptance error:', err);
    return i.editReply({ content: t('⚠️ အတည်ပြုချက် မသေချာပါ။ `kauth` ဖြင့် ပြန်စစ်ပါ။', '⚠️ Authorization not confirmed. Check `kauth` before retrying.') });
  }
  if (result === 'granted' || result === 'accepted') setLangCache(ownerId, lang);
  const messages = {
    granted: t('✅ ကစားခွင့်ရရှိပါပြီ! 🎁 စတင်ဆု **+50,000 coins** ရရှိပါပြီ။ `khelp` သို့မဟုတ် `kcash`', '✅ Authorized! 🎁 You received **+50,000 coins**. Use `khelp` or `kcash`.'),
    accepted: t('✅ ကစားခွင့်ရရှိပါပြီ! မူလ Coins လက်ကျန် မပြောင်းပါ။ `khelp`', '✅ Authorized! Existing balance unchanged. Use `khelp`.'),
    already: t('✅ စည်းမျဉ်း လက်ခံပြီးသားပါ။ စတင်ဆု ထပ်မရပါ။ `khelp`', '✅ Already authorized. The starter reward cannot be claimed again. Use `khelp`.'),
    unavailable: t('⚠️ အတည်ပြု၍ မရပါ။ `kauth` သို့မဟုတ် Admin ထံ ဆက်သွယ်ပါ။', '⚠️ Authorization unavailable. Use `kauth` or contact an admin.'),
  };
  await i.editReply({ content: messages[result], allowedMentions: NO_MENTIONS });
  if (result !== 'unavailable') {
    // Remove outdated reward instructions on this message; never change the database here.
    const done = new EmbedBuilder().setColor('#2ECC71')
      .setTitle(t('✅ ကစားခွင့် ရရှိပါပြီ', '✅ Authorized'))
      .setDescription(messages[result]);
    await i.message.edit({ embeds: [done], components: [], allowedMentions: NO_MENTIONS }).catch(() => {});
  }
}

module.exports = { RULES_VERSION, STARTER_COINS, AUTH_COMMANDS, isAuthorized, authorizationRequired, languagePayload, rulesPayload, sendRules, acceptRules, handleRulesInteraction };
