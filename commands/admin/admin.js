const { isOwner, findAnimal } = require('../../utils/helpers');
const { resolveAdminTarget, parseAmount } = require('../../utils/adminHelper');
const { getAnimalMeta, syncCollection, syncZooStats } = require('../../utils/huntingHelper');
const { CRATE_CODE, CRATE_EMOJI, findItemById, receiveDroppedItem } = require('../../data/shopItems');
const { findRing } = require('../../data/rings');
const { L } = require('../../utils/i18n');

module.exports = [
  // ၁။ Coins ထည့်ပေးခြင်း (Kaddcoin <@user/ID> <amount>)
  {
    names: ['addcoin', 'addcoins'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        return message.reply(
          L(user, '🚫 ဒီ Command ကို Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 This command is for Bot Owners only.')
        );
      }

      const target = await resolveAdminTarget(message, args[0]);
      const amount = parseAmount(args[1]);
      if (!target || isNaN(amount)) {
        return message.reply(
          L(user, '❌ အသုံးပြုပုံ: `Kaddcoin <@user/ID> <amount>`', '❌ Usage: `Kaddcoin <@user/ID> <amount>`')
        );
      }

      target.dbUser.balance += amount;
      await target.dbUser.save();

      return message.reply(
        L(
          user,
          `✅ **${target.username}** ထံသို့ **+${amount.toLocaleString()} coins** ထည့်ပေးပြီးပါပြီ! (လက်ကျန်: **${target.dbUser.balance.toLocaleString()} coins**)`,
          `✅ Added **+${amount.toLocaleString()} coins** to **${target.username}**! (Balance: **${target.dbUser.balance.toLocaleString()} coins**)`
        )
      );
    },
  },

  // ၂။ Coins နုတ်ယူခြင်း (Kremovecoin <@user/ID> <amount>)
  {
    names: ['removecoin', 'removecoins', 'takecoin'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        return message.reply(
          L(user, '🚫 ဒီ Command ကို Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 This command is for Bot Owners only.')
        );
      }

      const target = await resolveAdminTarget(message, args[0]);
      const amount = parseAmount(args[1]);
      if (!target || isNaN(amount)) {
        return message.reply(
          L(user, '❌ အသုံးပြုပုံ: `Kremovecoin <@user/ID> <amount>`', '❌ Usage: `Kremovecoin <@user/ID> <amount>`')
        );
      }

      target.dbUser.balance = Math.max(0, target.dbUser.balance - amount);
      await target.dbUser.save();

      return message.reply(
        L(
          user,
          `✅ **${target.username}** ထံမှ **-${amount.toLocaleString()} coins** နုတ်ယူပြီးပါပြီ! (လက်ကျန်: **${target.dbUser.balance.toLocaleString()} coins**)`,
          `✅ Removed **-${amount.toLocaleString()} coins** from **${target.username}**! (Balance: **${target.dbUser.balance.toLocaleString()} coins**)`
        )
      );
    },
  },

  // ၃။ Coins ပမာဏ တိုက်ရိုက်သတ်မှတ်ခြင်း (Ksetcoin <@user/ID> <amount>)
  {
    names: ['setcoin', 'setcoins'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        return message.reply(
          L(user, '🚫 ဒီ Command ကို Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 This command is for Bot Owners only.')
        );
      }

      const target = await resolveAdminTarget(message, args[0]);
      const amount = parseAmount(args[1], true);
      if (!target || isNaN(amount)) {
        return message.reply(
          L(user, '❌ အသုံးပြုပုံ: `Ksetcoin <@user/ID> <amount>`', '❌ Usage: `Ksetcoin <@user/ID> <amount>`')
        );
      }

      target.dbUser.balance = amount;
      await target.dbUser.save();

      return message.reply(
        L(
          user,
          `✅ **${target.username}** ၏ လက်ကျန်ငွေကို **${amount.toLocaleString()} coins** သို့ သတ်မှတ်ပြီးပါပြီ!`,
          `✅ Set **${target.username}**'s balance to **${amount.toLocaleString()} coins**!`
        )
      );
    },
  },

  // ၄။ Lucky Crate ထည့်ပေးခြင်း (Kaddcrate <@user/ID> <count>)
  {
    names: ['addcrate', 'addcrates', 'addlc'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        return message.reply(
          L(user, '🚫 ဒီ Command ကို Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 This command is for Bot Owners only.')
        );
      }

      const target = await resolveAdminTarget(message, args[0]);
      const count = parseAmount(args[1]);
      if (!target || isNaN(count)) {
        return message.reply(
          L(user, '❌ အသုံးပြုပုံ: `Kaddcrate <@user/ID> <count>`', '❌ Usage: `Kaddcrate <@user/ID> <count>`')
        );
      }

      target.dbUser.boxes = (target.dbUser.boxes || 0) + count;
      await target.dbUser.save();

      return message.reply(
        L(
          user,
          `${CRATE_EMOJI} **${target.username}** ထံသို့ \`${CRATE_CODE}\` ${CRATE_EMOJI} **+${count.toLocaleString()}** ထည့်ပေးပြီးပါပြီ! (စုစုပေါင်း: **${target.dbUser.boxes.toLocaleString()}**)`,
          `${CRATE_EMOJI} Added \`${CRATE_CODE}\` ${CRATE_EMOJI} **+${count.toLocaleString()}** to **${target.username}**! (Total: **${target.dbUser.boxes.toLocaleString()}**)`
        )
      );
    },
  },

  // ၅။ တိရစ္ဆာန် တိုက်ရိုက်ထည့်ပေးခြင်း (Kaddanimal <@user/ID> <animalId> [qty])
  {
    names: ['addanimal', 'giveanimal'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        return message.reply(
          L(user, '🚫 ဒီ Command ကို Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 This command is for Bot Owners only.')
        );
      }

      const target = await resolveAdminTarget(message, args[0]);
      const animal = findAnimal(args[1]);
      const qty = args[2] !== undefined ? parseAmount(args[2]) : 1;

      if (!target || !animal || isNaN(qty)) {
        return message.reply(
          L(
            user,
            '❌ အသုံးပြုပုံ: `Kaddanimal <@user/ID> <animalId> [အရေအတွက်]` (ဥပမာ - `Kaddanimal @user celestiallord 1`)',
            '❌ Usage: `Kaddanimal <@user/ID> <animalId> [qty]` (e.g. `Kaddanimal @user celestiallord 1`)'
          )
        );
      }

      if (!target.dbUser.zoo) target.dbUser.zoo = {};
      target.dbUser.zoo[animal.name] = (Number(target.dbUser.zoo[animal.name]) || 0) + qty;
      target.dbUser.markModified('zoo');
      syncCollection(target.dbUser);
      syncZooStats(target.dbUser);
      await target.dbUser.save();

      const meta = getAnimalMeta(animal);
      return message.reply(
        L(
          user,
          `🐾 **${target.username}** ထံသို့ ${meta.rankEmoji} ${animal.emoji} (\`${animal.id}\`) × **${qty}** ထည့်ပေးပြီးပါပြီ!`,
          `🐾 Added ${meta.rankEmoji} ${animal.emoji} (\`${animal.id}\`) × **${qty}** to **${target.username}**!`
        )
      );
    },
  },

  // ၆။ Hunt Item တိုက်ရိုက်ထည့်ပေးခြင်း (Kadditem <@user/ID> <011-037>)
  {
    names: ['additem', 'giveitem'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        return message.reply(
          L(user, '🚫 ဒီ Command ကို Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 This command is for Bot Owners only.')
        );
      }

      const target = await resolveAdminTarget(message, args[0]);
      const item = findItemById(args[1]);
      if (!target || !item) {
        return message.reply(
          L(
            user,
            '❌ အသုံးပြုပုံ: `Kadditem <@user/ID> <011-037>` (ဥပမာ - `Kadditem @user 017`)',
            '❌ Usage: `Kadditem <@user/ID> <011-037>` (e.g. `Kadditem @user 017`)'
          )
        );
      }

      const res = receiveDroppedItem(target.dbUser, item);
      await target.dbUser.save();

      const note = res.equipped
        ? L(user, 'တိုက်ရိုက် တပ်ဆင်ပြီး', 'Equipped immediately')
        : L(user, 'အိတ် (Storage) ထဲ သိမ်းဆည်းပြီး', 'Stored in inventory');
      return message.reply(
        L(
          user,
          `🎒 **${target.username}** ထံသို့ \`${item.code}\` ${item.emoji} ထည့်ပေးပြီးပါပြီ! *(${note})*`,
          `🎒 Added \`${item.code}\` ${item.emoji} to **${target.username}**! *(${note})*`
        )
      );
    },
  },

  // ၇။ Marriage Ring တိုက်ရိုက်ထည့်ပေးခြင်း (Kaddring <@user/ID> <041-045> [qty])
  {
    names: ['addring', 'givering'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        return message.reply(
          L(user, '🚫 ဒီ Command ကို Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 This command is for Bot Owners only.')
        );
      }

      const target = await resolveAdminTarget(message, args[0]);
      const ring = findRing(args[1]);
      const qty = args[2] !== undefined ? parseAmount(args[2]) : 1;

      if (!target || !ring || isNaN(qty)) {
        return message.reply(
          L(
            user,
            '❌ အသုံးပြုပုံ: `Kaddring <@user/ID> <041-045> [အရေအတွက်]`',
            '❌ Usage: `Kaddring <@user/ID> <041-045> [qty]`'
          )
        );
      }

      target.dbUser.rings = target.dbUser.rings || {};
      target.dbUser.rings[ring.id] = (Number(target.dbUser.rings[ring.id]) || 0) + qty;
      target.dbUser.markModified('rings');
      await target.dbUser.save();

      return message.reply(
        L(
          user,
          `💍 **${target.username}** ထံသို့ \`${ring.code}\` ${ring.emoji} × **${qty}** ထည့်ပေးပြီးပါပြီ!`,
          `💍 Added \`${ring.code}\` ${ring.emoji} × **${qty}** to **${target.username}**!`
        )
      );
    },
  },

  // ၈။ Profile Level သို့မဟုတ် Battle Level သတ်မှတ်ခြင်း (Ksetlvl <@user/ID> <profile/battle> <level>)
  {
    names: ['setlvl', 'setlevel'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        return message.reply(
          L(user, '🚫 ဒီ Command ကို Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 This command is for Bot Owners only.')
        );
      }

      const target = await resolveAdminTarget(message, args[0]);
      const type = args[1]?.toLowerCase();
      const lvl = parseAmount(args[2]);

      if (!target || !['profile', 'p', 'battle', 'b'].includes(type) || isNaN(lvl) || lvl > 999) {
        return message.reply(
          L(
            user,
            '❌ အသုံးပြုပုံ: `Ksetlvl <@user/ID> <profile|battle> <1-999>`',
            '❌ Usage: `Ksetlvl <@user/ID> <profile|battle> <1-999>`'
          )
        );
      }

      if (type === 'profile' || type === 'p') {
        target.dbUser.level = lvl;
        target.dbUser.exp = 0;
        await target.dbUser.save();
        return message.reply(
          L(
            user,
            `🏅 **${target.username}** ၏ **Profile Level** ကို **Lv.${lvl}** သို့ ပြောင်းလဲပြီးပါပြီ!`,
            `🏅 Set **${target.username}**'s **Profile Level** to **Lv.${lvl}**!`
          )
        );
      }

      target.dbUser.battleLevel = lvl;
      target.dbUser.battleExp = 0;
      await target.dbUser.save();
      return message.reply(
        L(
          user,
          `⚔️ **${target.username}** ၏ **Battle Level** ကို **Lv.${lvl}** သို့ ပြောင်းလဲပြီးပါပြီ!`,
          `⚔️ Set **${target.username}**'s **Battle Level** to **Lv.${lvl}**!`
        )
      );
    },
  },
];