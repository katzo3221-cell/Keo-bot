const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');
const { User, getUser, addProfileExp, updateQuestProgress } = require('../../models/User');
const { CRATE_CODE, CRATE_EMOJI } = require('../../data/shopItems');
const { L, isEn } = require('../../utils/i18n');

const EPHEMERAL_FLAG = MessageFlags?.Ephemeral ?? 64;

function formatHMS(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${h}H ${m}M ${s}S`;
}

module.exports = [
  // ၁။ လက်ကျန်ငွေ စစ်ဆေးခြင်း (Kcash / Kbal) — OwO Style Plain Text
  {
    names: ['cash', 'bal'],
    async execute(message, args, user) {
      const bal = (user.balance || 0).toLocaleString();
      const boxes = (user.boxes || 0).toLocaleString();
      return message.reply(
        L(
          user,
          `💰 | **${message.author.username}**, သင့်လက်ကျန်ငွေမှာ **${bal} coins** ဖြစ်ပါတယ်!\n` +
          `\`${CRATE_CODE}\` ${CRATE_EMOJI} | **×${boxes}**`,
          `💰 | **${message.author.username}**, you currently have **${bal} coins**!\n` +
          `\`${CRATE_CODE}\` ${CRATE_EMOJI} | **×${boxes}**`
        )
      );
    },
  },

  // ၂။ နေ့စဉ် အခမဲ့ငွေ၊ Profile EXP နှင့် Crate ထုတ်ယူခြင်း (Kdaily) — OwO Daily Style
  {
    names: ['daily'],
    async execute(message, args, user) {
      const now = Date.now();
      const cooldown = 24 * 60 * 60 * 1000;

      if (now - user.lastDaily < cooldown) {
        const remaining = cooldown - (now - user.lastDaily);
        const hms = formatHMS(remaining);
        return message.reply(
          L(
            user,
            `⏱️ | **${message.author.username}**, နေ့စဉ်ဆုကြေး ထုတ်ပြီးသား ဖြစ်ပါတယ်!\n` +
            `⏱️ | နောက်တစ်ကြိမ် ထုတ်ယူနိုင်ရန်: **${hms}**`,
            `⏱️ | **${message.author.username}**, you already claimed your daily reward!\n` +
            `⏱️ | Your next daily is in: **${hms}**`
          )
        );
      }

      if (user.lastDaily > 0 && now - user.lastDaily <= 48 * 60 * 60 * 1000) {
        user.dailyStreak = (user.dailyStreak || 0) + 1;
      } else {
        user.dailyStreak = 1;
      }

      const MAX_DAILY = 10000;
      const currentLevel = user.level || 1;
      const currentExp = user.exp || 0;

      const baseReward = 500;
      const levelBonus = (currentLevel - 1) * 200;
      const expBonus = Math.floor(currentExp * 0.5);
      const streakBonus = (user.dailyStreak - 1) * 100;
      const reward = Math.min(baseReward + levelBonus + expBonus + streakBonus, MAX_DAILY);

      let dailyCrates = 2;
      let streakBonusText = '';
      if (user.dailyStreak % 3 === 0) {
        dailyCrates += 1;
        streakBonusText = ' *(🔥 Streak Bonus +1)*';
      }

      user.boxes = (user.boxes || 0) + dailyCrates;
      user.balance += reward;
      user.lastDaily = now;

      const expRes = addProfileExp(user, 100);
      await user.save();

      const maxNote = reward >= MAX_DAILY ? ' *(MAX)*' : '';
      return message.reply(
        L(
          user,
          `💰 | **${message.author.username}**, နေ့စဉ်ဆုကြေး **${reward.toLocaleString()} coins**${maxNote} \`(+${expRes.addedExp} EXP)\` ရရှိပါပြီ!\n` +
          `🔥 | Daily Streak: **${user.dailyStreak} ရက်**\n` +
          `${CRATE_EMOJI} | \`${CRATE_CODE}\` **+${dailyCrates} လုံး** ရရှိပါတယ်!${streakBonusText} *(\`Kopen ${CRATE_CODE}\`)*\n` +
          `⏱️ | နောက်တစ်ကြိမ် ထုတ်ယူနိုင်ရန်: **24H 0M 0S**${expRes.levelUpText}`,
          `💰 | **${message.author.username}**, here is your daily **${reward.toLocaleString()} coins**${maxNote} \`(+${expRes.addedExp} EXP)\`!\n` +
          `🔥 | You're on a **${user.dailyStreak} day** streak!\n` +
          `${CRATE_EMOJI} | You received \`${CRATE_CODE}\` **+${dailyCrates}**!${streakBonusText} *(\`Kopen ${CRATE_CODE}\`)*\n` +
          `⏱️ | Your next daily is in: **24H 0M 0S**${expRes.levelUpText}`
        )
      );
    },
  },

  // ၃။ အလုပ်လုပ်ပြီး ပိုက်ဆံရှာခြင်း (Kwork)
  {
    names: ['work'],
    async execute(message, args, user) {
      const now = Date.now();
      const cooldown = 30 * 60 * 1000;

      if (now - user.lastWork < cooldown) {
        const remaining = cooldown - (now - user.lastWork);
        const minutes = Math.ceil(remaining / (1000 * 60));
        return message.reply(
          L(
            user,
            `😓 အလုပ်လုပ်ထားတာ မောနေပါပြီ။ နောက်ထပ် **${minutes} မိနစ်** နေမှ ပြန်လုပ်နိုင်ပါမယ်။`,
            `😓 You're tired from working. Try again in **${minutes}m**.`
          )
        );
      }

      const MAX_WORK = 3000;
      const currentLevel = user.level || 1;
      const currentExp = user.exp || 0;

      const jobs = isEn(user)
        ? ['delivering pizza', 'washing cars', 'writing code', 'making coffee', 'delivering packages']
        : ['ပီဇာပို့ခြင်း', 'ကားရေဆေးခြင်း', 'Coding ရေးပေးခြင်း', 'ကော်ဖီဖျော်ခြင်း', 'Delivery ပို့ခြင်း'];
      const job = jobs[Math.floor(Math.random() * jobs.length)];

      const baseEarned = Math.floor(Math.random() * 151) + 50;
      const levelBonus = (currentLevel - 1) * 60;
      const expBonus = Math.floor(currentExp * 0.15);
      const earned = Math.min(baseEarned + levelBonus + expBonus, MAX_WORK);

      user.balance += earned;
      user.lastWork = now;

      updateQuestProgress(user, 'work', 1);

      const expRes = addProfileExp(user, 35);
      await user.save();

      const maxNote = earned >= MAX_WORK ? ' *(MAX)*' : '';
      return message.reply(
        L(
          user,
          `💼 **Profile Lv.${currentLevel}** — သင်သည် **${job}** ဖြင့် လုပ်အားခ **${earned.toLocaleString()} coins**${maxNote} နှင့် **+${expRes.addedExp} Profile EXP** ရရှိခဲ့ပါတယ်!${expRes.levelUpText}`,
          `💼 **Profile Lv.${currentLevel}** — You earned **${earned.toLocaleString()} coins**${maxNote} and **+${expRes.addedExp} Profile EXP** by **${job}**!${expRes.levelUpText}`
        )
      );
    },
  },

  // ၄။ သူငယ်ချင်းဆီ ပိုက်ဆံလွှဲပေးခြင်း (Kgive @user 100)
  {
    names: ['give'],
    async execute(message, args, user) {
      const target = message.mentions.users.first();
      const amountArg = args.find((a) => !a.startsWith('<@'));
      const amount = parseInt(String(amountArg || '').replace(/,/g, ''), 10);

      if (!target || target.bot) {
        return message.reply(
          L(
            user,
            '❌ ပိုက်ဆံလွှဲပေးမယ့် သူကို Mention ခေါ်ပါ။ (ဥပမာ - `Kgive @User 100`)',
            '❌ Please mention a user to send coins to! (e.g. `Kgive @User 100`)'
          )
        );
      }
      if (target.id === message.author.id) {
        return message.reply(
          L(
            user,
            '❌ ကိုယ့်ကိုယ်ကိုယ် ပြန်လွှဲလို့ မရပါဘူး။',
            '❌ You cannot send coins to yourself.'
          )
        );
      }
      if (isNaN(amount) || amount <= 0) {
        return message.reply(
          L(
            user,
            '❌ လွှဲမယ့် ပမာဏ မှန်ကန်စွာ ထည့်ပါ။',
            '❌ Please enter a valid amount to transfer.'
          )
        );
      }
      if (amount > user.balance) {
        return message.reply(
          L(user, '❌ လက်ကျန်ငွေ မလုံလောက်ပါ!', '❌ Insufficient balance!')
        );
      }

      const confirmEmbed = new EmbedBuilder()
        .setColor('#F1C40F')
        .setTitle(
          L(
            user,
            '💸 ငွေလွှဲပြောင်းမှု အတည်ပြုချက် (Confirm Transfer)',
            '💸 Confirm Coin Transfer'
          )
        )
        .setDescription(
          L(
            user,
            `**${message.author.username}** သည် **${target.username}** ထံသို့ **${amount.toLocaleString()} coins** လွှဲပေးမှာ သေချာပါသလား?\n*(၃၀ စက္ကန့်အတွင်း အောက်ပါခလုတ်ကို နှိပ်၍ ရွေးချယ်ပါ)*`,
            `Are you sure **${message.author.username}** wants to send **${amount.toLocaleString()} coins** to **${target.username}**?\n*(Choose within 30 seconds)*`
          )
        );

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('give_confirm')
          .setLabel(L(user, '✅ Confirm (အတည်ပြုမည်)', '✅ Confirm'))
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId('give_reject')
          .setLabel(L(user, '❌ Reject (ပယ်ဖျက်မည်)', '❌ Cancel'))
          .setStyle(ButtonStyle.Danger)
      );

      const promptMsg = await message.reply({ embeds: [confirmEmbed], components: [row] });
      const collector = promptMsg.createMessageComponentCollector({ time: 30000 });
      let handled = false;

      collector.on('collect', async (i) => {
        try {
          if (i.user.id !== message.author.id) {
            return i.reply({
              content: L(
                i.user.id,
                '❌ ဒါက သင့်ရဲ့ ငွေလွှဲမှု မဟုတ်ပါဘူး!',
                '❌ This transfer is not yours!'
              ),
              flags: EPHEMERAL_FLAG,
            });
          }
          if (handled) return;
          handled = true;

          if (i.customId === 'give_reject') {
            collector.stop('rejected');
            const rejectEmbed = new EmbedBuilder()
              .setColor('#E74C3C')
              .setDescription(
                L(
                  user,
                  `❌ **${message.author.username}** က **${target.username}** ထံ ငွေလွှဲခြင်းကို ပယ်ဖျက်လိုက်ပါပြီ။`,
                  `❌ **${message.author.username}** cancelled the transfer to **${target.username}**.`
                )
              );
            return i.update({ embeds: [rejectEmbed], components: [] });
          }

          if (i.customId === 'give_confirm') {
            collector.stop('confirmed');

            await getUser(target.id, target.username);

            const deducted = await User.findOneAndUpdate(
              { userId: message.author.id, balance: { $gte: amount } },
              { $inc: { balance: -amount } },
              { new: true }
            );

            if (!deducted) {
              const errEmbed = new EmbedBuilder()
                .setColor('#E74C3C')
                .setDescription(L(user, '❌ လက်ကျန်ငွေ မလုံလောက်တော့ပါ!', '❌ Insufficient balance!'));
              return i.update({ embeds: [errEmbed], components: [] });
            }

            try {
              await User.updateOne(
                { userId: target.id },
                { $inc: { balance: amount }, $set: { username: target.username } }
              );
            } catch (transferErr) {
              await User.updateOne(
                { userId: message.author.id },
                { $inc: { balance: amount } }
              ).catch(() => {});
              throw transferErr;
            }

            const successEmbed = new EmbedBuilder()
              .setColor('#2ECC71')
              .setDescription(
                L(
                  user,
                  `💸 **${message.author.username}** က **${target.username}** ထံသို့ **${amount.toLocaleString()} coins** လွှဲပေးလိုက်ပါပြီ!`,
                  `💸 **${message.author.username}** sent **${amount.toLocaleString()} coins** to **${target.username}**!`
                )
              );
            return i.update({ embeds: [successEmbed], components: [] });
          }
        } catch (err) {
          console.error('Give Collect Error:', err);
          await promptMsg
            .edit({
              content: L(
                user,
                '⚠️ ငွေလွှဲရာတွင် အမှားဖြစ်ပွားသွားပါတယ်။ ခဏနေမှ ထပ်စမ်းပါ။',
                '⚠️ An error occurred during the transfer. Please try again later.'
              ),
              embeds: [],
              components: [],
            })
            .catch(() => {});
        }
      });

      collector.on('end', async (_, reason) => {
        if (reason === 'time' && !handled) {
          const timeoutEmbed = new EmbedBuilder()
            .setColor('#95A5A6')
            .setDescription(
              L(
                user,
                '⏳ အချိန်စေ့သွားသဖြင့် ငွေလွှဲမှု အလိုအလျောက် ပျက်ပြယ်သွားပါပြီ။',
                '⏳ Transfer request expired.'
              )
            );
          await promptMsg.edit({ embeds: [timeoutEmbed], components: [] }).catch(() => {});
        }
      });
    },
  },
];