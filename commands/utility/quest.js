const { activeGambling, processingUsers } = require('../../utils/gamblingState');
const { COLORS, bar, openMenu } = require('../../utils/ui');
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const {
  getUser,
  DAILY_QUESTS_LIST,
  ensureDailyQuests,
  addProfileExp,
} = require('../../models/User');
const { CRATE_CODE, CRATE_EMOJI } = require('../../data/shopItems');
const { L, isEn } = require('../../utils/i18n');

async function claimQuests(user, reply) {
  ensureDailyQuests(user);
  const qData = user.dailyQuests;
        let totalCoins = 0;
        let totalCrates = 0;
        let totalExp = 0;
        let claimedCount = 0;

        for (const q of DAILY_QUESTS_LIST) {
          const progress = qData[q.id] || 0;
          const alreadyClaimed = qData.claimed.includes(q.id);
          if (progress >= q.target && !alreadyClaimed) {
            qData.claimed.push(q.id);
            totalCoins += q.rewardCoins;
            totalCrates += q.rewardCrates;
            totalExp += q.rewardExp;
            claimedCount += 1;
          }
        }

        if (claimedCount === 0) {
          return reply(
            L(
              user,
              '❌ ထုတ်ယူစရာ ပြီးစီးထားသော Quest မရှိသေးပါဘူး! `Kquest` တွင် တိုးတက်မှုကို စစ်ဆေးပါ။',
              '❌ No completed quests available to claim! Check your progress with `Kquest`.'
            )
          );
        }

        user.balance += totalCoins;
        user.boxes = (user.boxes || 0) + totalCrates;
        user.markModified('dailyQuests');

        const expRes = addProfileExp(user, totalExp);
        await user.save();

        const crateTextMm = totalCrates > 0 ? `, \`${CRATE_CODE}\` ${CRATE_EMOJI} **+${totalCrates} လုံး**` : '';
        const crateTextEn = totalCrates > 0 ? `, \`${CRATE_CODE}\` ${CRATE_EMOJI} **+${totalCrates}**` : '';

        return reply(
          L(
            user,
            `🎉 **Daily Quest ${claimedCount} ခု** အတွက် ဆုထုတ်ယူပြီးပါပြီ!\n💰 **+${totalCoins.toLocaleString()} coins**${crateTextMm}, ✨ **+${expRes.addedExp} Profile EXP**${expRes.levelUpText}`,
            `🎉 Claimed **${claimedCount} Daily Quest(s)**!\n💰 **+${totalCoins.toLocaleString()} coins**${crateTextEn}, ✨ **+${expRes.addedExp} Profile EXP**${expRes.levelUpText}`
          )
        );
      
}
function buildQuestView(message, user) {
  ensureDailyQuests(user);
  const qData = user.dailyQuests;
      let hasClaimable = false;
      let completeCount = 0;
      let claimedTotal = 0;
      const lines = DAILY_QUESTS_LIST.map((q) => {
        const progress = Math.min(qData[q.id] || 0, q.target);
        const claimed = qData.claimed.includes(q.id);
        const completed = progress >= q.target;

        if (completed) completeCount++;
        if (claimed) claimedTotal++;
        if (completed && !claimed) hasClaimable = true;

        const status = claimed
          ? L(user, '✅ ထုတ်ယူပြီး', '✅ Claimed')
          : completed
            ? L(user, '🎁 **ထုတ်ယူနိုင်ပြီ!**', '🎁 **Ready to claim!**')
            : `⏳ \`${progress}/${q.target}\``;

        const title = isEn(user) ? q.titleEn : q.title;
        const crateReward = q.rewardCrates > 0 ? ` + \`${CRATE_CODE}\` ${CRATE_EMOJI}×${q.rewardCrates}` : '';
        const rewardLine = `💰 ${q.rewardCoins.toLocaleString()}${crateReward} + ✨ ${q.rewardExp} EXP`;

        return `**${title}**\n${bar(progress, q.target)} \`${progress}/${q.target}\`\n${status} • *${rewardLine}*`;
      });

      const embed = new EmbedBuilder()
        .setColor(hasClaimable ? COLORS.animals : COLORS.purple)
        .setTitle(
          L(
            user,
            `📋 ${message.author.username} ၏ နေ့စဉ် Mission များ (Daily Quests)`,
            `📋 ${message.author.username}'s Daily Quests`
          )
        )
        .setDescription(`**${completeCount}/${DAILY_QUESTS_LIST.length} completed • ${claimedTotal} claimed**\n${bar(completeCount, DAILY_QUESTS_LIST.length)}\n\n${lines.join('\n\n')}`)
        .setFooter({
          text: hasClaimable
            ? L(user, 'ဆုထုတ်ယူရန် `Kquest claim` ဟု ရိုက်ပါ!', 'Type `Kquest claim` to collect your rewards!')
            : L(user, 'နေ့စဉ် ည ၁၂ နာရီ (မြန်မာစံတော်ချိန်) တွင် အသစ်ပြန်စပါမည်', 'Resets daily at midnight (Myanmar Time)'),
        });

  const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('keo_quest_claim').setLabel('Claim Rewards').setEmoji('🎁').setStyle(ButtonStyle.Success).setDisabled(!hasClaimable));
  return { embeds: [embed], components: [row] };
}
module.exports = [{
  names: ['quest', 'quests', 'q'],
  async execute(message, args, user) {
    if (['claim', 'c', 'collect'].includes(args[0]?.toLowerCase())) return claimQuests(user, text => message.reply(text));
    const uid = message.author.id;
    return openMenu(message, user, user, state => buildQuestView(message, state), async i => {
      if (!i.isButton() || i.customId !== 'keo_quest_claim') return null;
      const reply = content => i.followUp({ content, flags: MessageFlags?.Ephemeral ?? 64 });
      if (activeGambling.has(uid) || processingUsers.has(uid)) { await reply(L(user, '⏳ လက်ရှိလုပ်ဆောင်ချက်ပြီးမှ ပြန်နှိပ်ပါ။', '⏳ Finish your current action first.')); return null; }
      processingUsers.add(uid);
      try {
        const fresh = await getUser(uid, message.author.username);
        if (fresh.isBanned || activeGambling.has(uid)) { await reply(L(user, '❌ ယခု ဆုထုတ်ယူ၍မရပါ။', '❌ Claim unavailable.')); return null; }
        await claimQuests(fresh, reply);
        return fresh;
      } finally { processingUsers.delete(uid); }
    }, { key: 'quest' });
  },
}];
