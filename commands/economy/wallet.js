const { bridge: legacyDrain } = require('../../utils/legacyDrain');
const { isAuthorized, authorizationRequired } = require('../../utils/authorization');
const { COLORS } = require('../../utils/ui');
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');

const {
  User,
  getUser,
  addProfileExp,
  updateQuestProgress,
} = require('../../models/User');

const {
  CRATE_CODE,
  CRATE_EMOJI,
} = require('../../data/shopItems');

const {
  L,
  isEn,
} = require('../../utils/i18n');

const {
  activeGambling,
  processingUsers,
} = require('../../utils/gamblingState');

const EPHEMERAL_FLAG =
  MessageFlags?.Ephemeral ?? 64;

// ==========================================
// TIME FORMAT
// ==========================================

function formatHMS(ms) {
  const totalSec = Math.max(
    0,
    Math.ceil(ms / 1000)
  );

  const h =
    Math.floor(totalSec / 3600);

  const m =
    Math.floor((totalSec % 3600) / 60);

  const s = totalSec % 60;

  return `${h}H ${m}M ${s}S`;
}

// ==========================================
// DATABASE TRANSACTION
// ==========================================

async function walletTransaction(fn) {
  let result;

  await User.db.transaction(
    async session => {
      result = await fn(session);
    }
  );

  return result;
}

async function freshWalletUser(
  uid,
  session
) {
  const user = await User.findOne({
    userId: uid,
  }).session(session);

  if (!user) {
    throw new Error(
      'Wallet user not found'
    );
  }

  if (user.isBanned) {
    throw new Error(
      'Wallet user banned'
    );
  }

  return user;
}

// ==========================================
// COMMAND EXPORTS
// ==========================================

module.exports = [

  // ========================================
  // CASH / BALANCE
  // ========================================

  {
    names: ['cash', 'bal'],

    async execute(message, args, user) {
      const bal =
        (user.balance || 0).toLocaleString();

      const boxes =
        (user.boxes || 0).toLocaleString();

      return message.reply({ embeds: [new EmbedBuilder()
        .setColor(COLORS.economy)
        .setAuthor({ name: 'KEO WALLET', iconURL: message.author.displayAvatarURL() })
        .setTitle(`${message.author.username} • Wallet`)
        .setDescription(`💰 **${bal}** coins`)
        .addFields({ name: '🎁 Crates', value: `\`${CRATE_CODE}\` ${CRATE_EMOJI} × **${boxes}**`, inline: true }, { name: '⭐ Level', value: `**${user.level || 1}**`, inline: true })
        .setFooter({ text: 'Kdaily • Kwork • Virtual coins only' })] });
    },
  },

  // ========================================
  // DAILY REWARD
  // ========================================

  {
    names: ['daily'],

    async execute(message) {

      const text =
        await walletTransaction(async session => {

          const user =
            await freshWalletUser(
              message.author.id,
              session
            );

          const now = Date.now();

          const cooldown =
            24 * 60 * 60 * 1000;

          if (
            now - user.lastDaily < cooldown
          ) {
            const remaining =
              cooldown -
              (now - user.lastDaily);

            const hms =
              formatHMS(remaining);

            return L(
              user,

              `⏱️ | **${message.author.username}**, နေ့စဉ်ဆုကြေး ထုတ်ပြီးသား ဖြစ်ပါတယ်!\n` +
              `⏱️ | နောက်တစ်ကြိမ် ထုတ်ယူနိုင်ရန်: **${hms}**`,

              `⏱️ | **${message.author.username}**, you already claimed your daily reward!\n` +
              `⏱️ | Your next daily is in: **${hms}**`
            );
          }

          if (
            user.lastDaily > 0 &&
            now - user.lastDaily <=
              48 * 60 * 60 * 1000
          ) {
            user.dailyStreak =
              (user.dailyStreak || 0) + 1;

          } else {
            user.dailyStreak = 1;
          }

          const MAX_DAILY = 10000;

          const currentLevel =
            user.level || 1;

          const currentExp =
            user.exp || 0;

          const baseReward = 500;

          const levelBonus =
            (currentLevel - 1) * 200;

          const expBonus =
            Math.floor(currentExp * 0.5);

          const streakBonus =
            (user.dailyStreak - 1) * 100;

          const reward = Math.min(
            baseReward +
            levelBonus +
            expBonus +
            streakBonus,
            MAX_DAILY
          );

          let dailyCrates = 2;
          let streakBonusText = '';

          if (user.dailyStreak % 3 === 0) {
            dailyCrates += 1;
            streakBonusText =
              ' *(🔥 Streak Bonus +1)*';
          }

          user.boxes =
            (user.boxes || 0) +
            dailyCrates;

          user.balance += reward;
          user.lastDaily = now;

          const expRes =
            addProfileExp(user, 100);

          await user.save({ session });

          const maxNote =
            reward >= MAX_DAILY
              ? ' *(MAX)*'
              : '';

          return L(
            user,

            `💰 | **${message.author.username}**, နေ့စဉ်ဆုကြေး **${reward.toLocaleString()} coins**${maxNote} \`(+${expRes.addedExp} EXP)\` ရရှိပါပြီ!\n` +
            `🔥 | Daily Streak: **${user.dailyStreak} ရက်**\n` +
            `${CRATE_EMOJI} | \`${CRATE_CODE}\` **+${dailyCrates} လုံး**${streakBonusText}\n` +
            `⏱️ | နောက်တစ်ကြိမ်: **24H 0M 0S**${expRes.levelUpText}`,

            `💰 | **${message.author.username}**, here is your daily **${reward.toLocaleString()} coins**${maxNote} \`(+${expRes.addedExp} EXP)\`!\n` +
            `🔥 | You're on a **${user.dailyStreak} day** streak!\n` +
            `${CRATE_EMOJI} | You received \`${CRATE_CODE}\` **+${dailyCrates}**${streakBonusText}\n` +
            `⏱️ | Next daily: **24H 0M 0S**${expRes.levelUpText}`
          );
        });

      return message.reply(text);
    },
  },

  // ========================================
  // WORK
  // ========================================

  {
    names: ['work'],

    async execute(message) {

      const text =
        await walletTransaction(async session => {

          const user =
            await freshWalletUser(
              message.author.id,
              session
            );

          const now = Date.now();

          const cooldown =
            30 * 60 * 1000;

          if (
            now - user.lastWork < cooldown
          ) {
            const remaining =
              cooldown -
              (now - user.lastWork);

            const minutes = Math.ceil(
              remaining / 60000
            );

            return L(
              user,
              `😓 အလုပ်လုပ်ထားတာ မောနေပါပြီ။ နောက်ထပ် **${minutes} မိနစ်** နေမှ ပြန်လုပ်နိုင်ပါမယ်။`,
              `😓 You're tired from working. Try again in **${minutes}m**.`
            );
          }

          const MAX_WORK = 3000;

          const currentLevel =
            user.level || 1;

          const currentExp =
            user.exp || 0;

          const jobs = isEn(user)
            ? [
                'delivering pizza',
                'washing cars',
                'writing code',
                'making coffee',
                'delivering packages',
              ]
            : [
                'ပီဇာပို့ခြင်း',
                'ကားရေဆေးခြင်း',
                'Coding ရေးပေးခြင်း',
                'ကော်ဖီဖျော်ခြင်း',
                'Delivery ပို့ခြင်း',
              ];

          const job =
            jobs[
              Math.floor(
                Math.random() * jobs.length
              )
            ];

          const baseEarned =
            Math.floor(
              Math.random() * 151
            ) + 50;

          const levelBonus =
            (currentLevel - 1) * 60;

          const expBonus =
            Math.floor(currentExp * 0.15);

          const earned = Math.min(
            baseEarned +
            levelBonus +
            expBonus,
            MAX_WORK
          );

          user.balance += earned;
          user.lastWork = now;

          updateQuestProgress(
            user,
            'work',
            1
          );

          const expRes =
            addProfileExp(user, 35);

          await user.save({ session });

          const maxNote =
            earned >= MAX_WORK
              ? ' *(MAX)*'
              : '';

          return L(
            user,

            `💼 **Profile Lv.${currentLevel}** — သင်သည် **${job}** ဖြင့် လုပ်အားခ **${earned.toLocaleString()} coins**${maxNote} နှင့် **+${expRes.addedExp} Profile EXP** ရရှိခဲ့ပါတယ်!${expRes.levelUpText}`,

            `💼 **Profile Lv.${currentLevel}** — You earned **${earned.toLocaleString()} coins**${maxNote} and **+${expRes.addedExp} Profile EXP** by **${job}**!${expRes.levelUpText}`
          );
        });

      return message.reply(text);
    },
  },

  // ========================================
  // GIVE COINS
  // ========================================

  {
    names: ['give'],

    async execute(message, args, user) {

      const target =
        message.mentions.users.first();

      const amountArg =
        args.find(
          a => !a.startsWith('<@')
        );

      const raw = String(amountArg || '')
        .replace(/,/g, '');

      const amount =
        /^\d+$/.test(raw)
          ? Number(raw)
          : NaN;

      if (!target || target.bot) {
        return message.reply(
          L(
            user,
            '❌ ပိုက်ဆံလွှဲပေးမယ့်သူကို Mention ခေါ်ပါ။ `Kgive @User 100`',
            '❌ Mention a user. `Kgive @User 100`'
          )
        );
      }

      if (
        target.id === message.author.id
      ) {
        return message.reply(
          L(
            user,
            '❌ ကိုယ့်ကိုယ်ကိုယ် ငွေလွှဲလို့မရပါဘူး။',
            '❌ You cannot send coins to yourself.'
          )
        );
      }

      if (
        !Number.isSafeInteger(amount) ||
        amount <= 0
      ) {
        return message.reply(
          L(
            user,
            '❌ လွှဲမည့် ပမာဏ မှန်ကန်စွာ ထည့်ပါ။',
            '❌ Enter a valid transfer amount.'
          )
        );
      }

      if (amount > user.balance) {
        return message.reply(
          L(
            user,
            '❌ လက်ကျန်ငွေ မလုံလောက်ပါ!',
            '❌ Insufficient balance!'
          )
        );
      }

      // ====================================
      // CONFIRM TRANSFER
      // ====================================

      const confirmEmbed =
        new EmbedBuilder()
          .setColor('#F1C40F')
          .setTitle(
            L(
              user,
              '💸 ငွေလွှဲမှု အတည်ပြုချက်',
              '💸 Confirm Coin Transfer'
            )
          )
          .setDescription(
            L(
              user,
              `**${message.author.username}** သည် **${target.username}** ထံသို့ **${amount.toLocaleString()} coins** လွှဲပေးမှာ သေချာပါသလား?\n*(၃၀ စက္ကန့်အတွင်း ရွေးချယ်ပါ)*`,
              `Send **${amount.toLocaleString()} coins** to **${target.username}**?\n*(Choose within 30 seconds)*`
            )
          );

      const row =
        new ActionRowBuilder()
          .addComponents(
            new ButtonBuilder()
              .setCustomId('give_confirm')
              .setLabel('✅ Confirm')
              .setStyle(ButtonStyle.Success),

            new ButtonBuilder()
              .setCustomId('give_reject')
              .setLabel('❌ Cancel')
              .setStyle(ButtonStyle.Danger)
          );

      const promptMsg =
        await message.reply({
          embeds: [confirmEmbed],
          components: [row],
        });

      const collector =
        legacyDrain.createCollector(promptMsg, {
          time: 30000,
        });

      let handled = false;

      // ====================================
      // TRANSFER INTERACTION
      // ====================================

      legacyDrain.on(collector, 'collect', async i => {

        if (
          i.user.id !== message.author.id
        ) {
          return i.reply({
            content: L(
              i.user.id,
              '❌ သင့်ငွေလွှဲမှု မဟုတ်ပါ။',
              '❌ Not your transfer.'
            ),
            flags: EPHEMERAL_FLAG,
          }).catch(() => {});
        }

        if (
          handled ||
          ![
            'give_confirm',
            'give_reject',
          ].includes(i.customId)
        ) {
          return i.deferUpdate()
            .catch(() => {});
        }

        handled = true;

        collector.stop(
          i.customId === 'give_confirm'
            ? 'confirmed'
            : 'rejected'
        );

        const sender =
          message.author.id;

        const recipient =
          target.id;

        let locked = false;

        const show = (color, text) =>
          promptMsg.edit({
            embeds: [
              new EmbedBuilder()
                .setColor(color)
                .setDescription(text),
            ],
            components: [],
          }).catch(console.error);

        try {

          // Discord ကို Database မလုပ်မီ
          // Interaction ACK ပြန်ပေးခြင်း

          await i.deferUpdate();

          if (
            i.customId === 'give_reject'
          ) {
            return await show(
              '#E74C3C',
              L(
                user,
                '❌ ငွေလွှဲမှု ပယ်ဖျက်ပြီးပါပြီ။',
                '❌ Transfer cancelled.'
              )
            );
          }

          // ==================================
          // LOCK BOTH PLAYERS
          // ==================================

          if (
            [sender, recipient].some(id =>
              activeGambling.has(id) ||
              processingUsers.has(id)
            )
          ) {
            return await show(
              '#E67E22',
              L(
                user,
                '⏳ တစ်ဦးဦး အလုပ်လုပ်နေဆဲဖြစ်သည်။ နောက်မှ ပြန်စမ်းပါ။',
                '⏳ One player is busy. Try again later.'
              )
            );
          }

          processingUsers.add(sender);
          processingUsers.add(recipient);

          locked = true;

          const recipientUser = await getUser(
            recipient,
            target.username
          );
          if (!isAuthorized(recipientUser)) return await show('#E74C3C', authorizationRequired(user));

          // ==================================
          // ATOMIC TRANSFER
          // ==================================

          const transferred =
            await walletTransaction(
              async session => {

                const debited =
                  await User.updateOne(
                    {
                      userId: sender,

                      isBanned: {
                        $ne: true,
                      },

                      balance: {
                        $gte: amount,
                      },
                    },
                    {
                      $inc: {
                        balance: -amount,
                      },
                    },
                    { session }
                  );

                if (
                  debited.matchedCount !== 1
                ) {
                  return false;
                }

                const credited =
                  await User.updateOne(
                    {
                      userId: recipient,

                      isBanned: {
                        $ne: true,
                      },

                      balance: {
                        $lte:
                          Number.MAX_SAFE_INTEGER -
                          amount,
                      },
                    },
                    {
                      $inc: {
                        balance: amount,
                      },
                    },
                    { session }
                  );

                if (
                  credited.matchedCount !== 1
                ) {
                  throw new Error(
                    'Recipient not eligible'
                  );
                }

                return true;
              }
            );

          if (!transferred) {
            return await show(
              '#E74C3C',
              L(
                user,
                '❌ ငွေလွှဲရန် မဖြစ်နိုင်ပါ။ လက်ကျန်ငွေ စစ်ပါ။',
                '❌ Transfer unavailable. Check your balance.'
              )
            );
          }

          await show(
            '#2ECC71',
            L(
              user,
              `💸 **${message.author.username}** က **${target.username}** ထံ **${amount.toLocaleString()} coins** လွှဲပေးလိုက်ပါပြီ!`,
              `💸 **${message.author.username}** sent **${amount.toLocaleString()} coins** to **${target.username}**!`
            )
          );

        } catch (err) {
          legacyDrain.uncertain();
          console.error(
            'Give Error:',
            err
          );

          await show(
            '#E67E22',
            L(
              user,
              '⚠️ ငွေလွှဲရလဒ် အတည်မပြုနိုင်ပါ။ ထပ်မလွှဲမီ လက်ကျန်ငွေ စစ်ပါ။',
              '⚠️ Transfer not confirmed. Check balances before retrying.'
            )
          );

        } finally {

          if (locked) {
            processingUsers.delete(sender);
            processingUsers.delete(recipient);
          }
        }
      });

      // ====================================
      // TRANSFER TIMEOUT
      // ====================================

      legacyDrain.on(collector, 'end',
        async (_, reason) => {

          if (
            reason === 'time' &&
            !handled
          ) {
            const timeoutEmbed =
              new EmbedBuilder()
                .setColor('#95A5A6')
                .setDescription(
                  L(
                    user,
                    '⏳ အချိန်စေ့သွားသဖြင့် ငွေလွှဲမှု ပျက်ပြယ်သွားပါပြီ။',
                    '⏳ Transfer request expired.'
                  )
                );

            await promptMsg.edit({
              embeds: [timeoutEmbed],
              components: [],
            }).catch(() => {});
          }
        }
      );
    },
  },
];