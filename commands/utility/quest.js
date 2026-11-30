const { EmbedBuilder } = require('discord.js');
const {
  DAILY_QUESTS_LIST,
  ensureDailyQuests,
  addProfileExp,
} = require('../../models/User');
const { CRATE_CODE, CRATE_EMOJI } = require('../../data/shopItems');
const { L, isEn } = require('../../utils/i18n');

module.exports = [
  // နေ့စဉ် Mission ကြည့်ခြင်း နှင့် ဆုထုတ်ယူခြင်း (Kquest / Kq / Kquest claim)
  {
    names: ['quest', 'quests', 'q'],
    async execute(message, args, user) {
      ensureDailyQuests(user);
      const qData = user.dailyQuests;
      const subCmd = args[0]?.toLowerCase();

      // ဆုလက်ဆောင် ထုတ်ယူခြင်း (Kquest claim)
      if (['claim', 'c', 'collect'].includes(subCmd)) {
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
          return message.reply(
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

        return message.reply(
          L(
            user,
            `🎉 **Daily Quest ${claimedCount} ခု** အတွက် ဆုထုတ်ယူပြီးပါပြီ!\n💰 **+${totalCoins.toLocaleString()} coins**${crateTextMm}, ✨ **+${expRes.addedExp} Profile EXP**${expRes.levelUpText}`,
            `🎉 Claimed **${claimedCount} Daily Quest(s)**!\n💰 **+${totalCoins.toLocaleString()} coins**${crateTextEn}, ✨ **+${expRes.addedExp} Profile EXP**${expRes.levelUpText}`
          )
        );
      }

      // Quest စာရင်း ပြသခြင်း
      let hasClaimable = false;
      const lines = DAILY_QUESTS_LIST.map((q) => {
        const progress = Math.min(qData[q.id] || 0, q.target);
        const claimed = qData.claimed.includes(q.id);
        const completed = progress >= q.target;

        if (completed && !claimed) hasClaimable = true;

        const status = claimed
          ? L(user, '✅ ထုတ်ယူပြီး', '✅ Claimed')
          : completed
            ? L(user, '🎁 **ထုတ်ယူနိုင်ပြီ!**', '🎁 **Ready to claim!**')
            : `⏳ \`${progress}/${q.target}\``;

        const title = isEn(user) ? q.titleEn : q.title;
        const crateReward = q.rewardCrates > 0 ? ` + \`${CRATE_CODE}\` ${CRATE_EMOJI}×${q.rewardCrates}` : '';
        const rewardLine = `💰 ${q.rewardCoins.toLocaleString()}${crateReward} + ✨ ${q.rewardExp} EXP`;

        return `${title}\n└ ${status} • *${rewardLine}*`;
      });

      const embed = new EmbedBuilder()
        .setColor(hasClaimable ? '#2ECC71' : '#F39C12')
        .setTitle(
          L(
            user,
            `📋 ${message.author.username} ၏ နေ့စဉ် Mission များ (Daily Quests)`,
            `📋 ${message.author.username}'s Daily Quests`
          )
        )
        .setDescription(lines.join('\n\n'))
        .setFooter({
          text: hasClaimable
            ? L(user, 'ဆုထုတ်ယူရန် `Kquest claim` ဟု ရိုက်ပါ!', 'Type `Kquest claim` to collect your rewards!')
            : L(user, 'နေ့စဉ် ည ၁၂ နာရီ (မြန်မာစံတော်ချိန်) တွင် အသစ်ပြန်စပါမည်', 'Resets daily at midnight (Myanmar Time)'),
        });

      return message.reply({ embeds: [embed] });
    },
  },
];