const { User } = require('../../models/User');
const { isOwner } = require('../../utils/helpers');
const { resolveAdminTarget } = require('../../utils/adminHelper');
const { L } = require('../../utils/i18n');

const { recoverPlayer } = require('../../utils/skmSessions');

module.exports = [
  {
    names: ['unlockgame'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        console.info('[SKM admin] unlockgame denied');
        return message.reply(L(user, '🚫 Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 Bot Owner only.'));
      }
      const match = /^(?:<@!?(\d{17,20})>|(\d{17,20}))$/.exec(args[0] || '');
      if (!match || args.length !== 1) {
        return message.reply(L(user, 'အသုံးပြုပုံ: Kunlockgame <@user/ID>', 'Usage: Kunlockgame <@user/ID>'));
      }
      const outcome = recoverPlayer(match[1] || match[2]);
      console.info('[SKM admin] unlockgame', outcome);
      if (outcome === 'settling') {
        return message.reply(L(user, 'ငွေရှင်းနေဆဲ ဖြစ်ပါသည်။ ပြီးဆုံးသည်အထိ စောင့်ပါ။', 'Settlement is in progress. Wait for it to finish.'));
      }
      if (outcome === 'absent') {
        return message.reply(L(user, 'လက်ရှိ SKM သို့မဟုတ် BJ ပွဲ မရှိပါ။', 'No active SKM or Blackjack session.'));
      }
      return message.reply(L(user, 'ကတ်ပွဲကို ပယ်ဖျက်ပြီးပါပြီ။', 'Card game session cancelled.'));
    },
  },

  // ၁။ Bot အသုံးပြုခွင့် ပိတ်ပင်ခြင်း (Kban <@user/ID>)
  {
    names: ['ban', 'banuser'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        return message.reply(
          L(user, '🚫 ဒီ Command ကို Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 This command is for Bot Owners only.')
        );
      }

      const target = await resolveAdminTarget(message, args[0]);
      if (!target) {
        return message.reply(
          L(user, '❌ အသုံးပြုပုံ: `Kban <@user/ID>`', '❌ Usage: `Kban <@user/ID>`')
        );
      }
      if (isOwner(target.id)) {
        return message.reply(
          L(user, '❌ Bot Owner ကို Ban လုပ်၍ မရပါ!', '❌ You cannot ban a Bot Owner!')
        );
      }

      target.dbUser.isBanned = true;
      await target.dbUser.save();

      return message.reply(
        L(
          user,
          `🚫 **${target.username}** (\`${target.id}\`) ကို Keo Bot အသုံးပြုခွင့် ပိတ်ပင်လိုက်ပါပြီ!`,
          `🚫 Banned **${target.username}** (\`${target.id}\`) from using Keo Bot!`
        )
      );
    },
  },

  // ၂။ Ban ပြန်ဖြုတ်ပေးခြင်း (Kunban <@user/ID>)
  {
    names: ['unban', 'unbanuser'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        return message.reply(
          L(user, '🚫 ဒီ Command ကို Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 This command is for Bot Owners only.')
        );
      }

      const target = await resolveAdminTarget(message, args[0]);
      if (!target) {
        return message.reply(
          L(user, '❌ အသုံးပြုပုံ: `Kunban <@user/ID>`', '❌ Usage: `Kunban <@user/ID>`')
        );
      }

      target.dbUser.isBanned = false;
      await target.dbUser.save();

      return message.reply(
        L(
          user,
          `✅ **${target.username}** (\`${target.id}\`) ၏ Ban ကို ပြန်လည်ဖြုတ်ပေးလိုက်ပါပြီ!`,
          `✅ Unbanned **${target.username}** (\`${target.id}\`)!`
        )
      );
    },
  },

  // ၃။ Leaderboard (Ktop) မှ ဖျောက်ထားခြင်း (Khidetop <@user/ID>)
  {
    names: ['hidetop', 'hidelb'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        return message.reply(
          L(user, '🚫 ဒီ Command ကို Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 This command is for Bot Owners only.')
        );
      }

      const target = await resolveAdminTarget(message, args[0]);
      if (!target) {
        return message.reply(
          L(user, '❌ အသုံးပြုပုံ: `Khidetop <@user/ID>`', '❌ Usage: `Khidetop <@user/ID>`')
        );
      }

      target.dbUser.isHiddenTop = true;
      await target.dbUser.save();

      return message.reply(
        L(
          user,
          `🙈 **${target.username}** ကို \`Ktop\` Leaderboard စာရင်းများမှ ဖျောက်ထားလိုက်ပါပြီ!`,
          `🙈 Hidden **${target.username}** from all \`Ktop\` leaderboards!`
        )
      );
    },
  },

  // ၄။ Leaderboard (Ktop) တွင် ပြန်ဖော်ပေးခြင်း (Kunhidetop <@user/ID>)
  {
    names: ['unhidetop', 'showtop', 'unhidelb'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        return message.reply(
          L(user, '🚫 ဒီ Command ကို Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 This command is for Bot Owners only.')
        );
      }

      const target = await resolveAdminTarget(message, args[0]);
      if (!target) {
        return message.reply(
          L(user, '❌ အသုံးပြုပုံ: `Kunhidetop <@user/ID>`', '❌ Usage: `Kunhidetop <@user/ID>`')
        );
      }

      target.dbUser.isHiddenTop = false;
      await target.dbUser.save();

      return message.reply(
        L(
          user,
          `👁️ **${target.username}** ကို \`Ktop\` Leaderboard စာရင်းများတွင် ပြန်လည်ဖော်ပြပေးလိုက်ပါပြီ!`,
          `👁️ **${target.username}** is now visible on \`Ktop\` leaderboards again!`
        )
      );
    },
  },

  // ၅။ AMV Lock ဖြုတ်ပေးခြင်း (Kunamv <@user/ID>)
  {
    names: ['unamv', 'unlockamv', 'fixamv'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        return message.reply(
          L(user, '🚫 ဒီ Command ကို Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 This command is for Bot Owners only.')
        );
      }

      const target = await resolveAdminTarget(message, args[0]);
      if (!target) {
        return message.reply(
          L(user, '❌ အသုံးပြုပုံ: `Kunamv <@user/ID>`', '❌ Usage: `Kunamv <@user/ID>`')
        );
      }

      const reset = { amvLocked: false, huntCount: 0 };
      if (target.dbUser.zooV2?.version === 2) reset['zooV2.huntsSinceVerification'] = 0;
      await User.updateOne({ userId: target.id }, { $set: reset });

      return message.reply(
        L(
          user,
          `🔓 **${target.username}** ၏ Anti-Macro Verification (AMV) Lock ကို ဖြုတ်ပေးပြီးပါပြီ!`,
          `🔓 Unlocked Anti-Macro Verification (AMV) for **${target.username}**!`
        )
      );
    },
  },

  // ၆။ ကစားသမား Data အားလုံး Reset ချခြင်း (Kresetuser <@user/ID> confirm)
  {
    names: ['resetuser', 'wipeuser'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        return message.reply(
          L(user, '🚫 ဒီ Command ကို Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 This command is for Bot Owners only.')
        );
      }

      const target = await resolveAdminTarget(message, args[0]);
      if (!target) {
        return message.reply(
          L(
            user,
            '❌ အသုံးပြုပုံ: `Kresetuser <@user/ID> confirm`',
            '❌ Usage: `Kresetuser <@user/ID> confirm`'
          )
        );
      }

      if (args[1]?.toLowerCase() !== 'confirm') {
        return message.reply(
          L(
            user,
            `⚠️ **${target.username}** ၏ Data အားလုံး ဖျက်ပစ်မှာ သေချာပါက \`Kresetuser ${target.id} confirm\` ဟု ထပ်ရိုက်ပါ။`,
            `⚠️ To confirm wiping all data for **${target.username}**, run \`Kresetuser ${target.id} confirm\`.`
          )
        );
      }

      if (target.dbUser.zooV2?.version === 2) {
        return message.reply(L(user, 'Zoo V2 အကောင့်ကို ဖျက်၍ မရပါ။',
          'Zoo V2 accounts require an escrow-aware retention procedure before account removal.'));
      }
      await User.deleteOne({ userId: target.id, 'zooV2.version': { $ne: 2 } });

      return message.reply(
        L(
          user,
          `🗑️ **${target.username}** (\`${target.id}\`) ၏ Database Data အားလုံးကို အပြီးတိုင် Reset ချပြီးပါပြီ!`,
          `🗑️ Permanently reset all database data for **${target.username}** (\`${target.id}\`)!`
        )
      );
    },
  },
];