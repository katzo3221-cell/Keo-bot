const { User } = require('../../models/User');
const { activeGambling, processingUsers } = require('../../utils/gamblingState');
const { isOwner, findAnimal } = require('../../utils/helpers');
const { resolveAdminTarget, parseAmount } = require('../../utils/adminHelper');
const { getAnimalMeta, syncCollection, syncZooStats } = require('../../utils/huntingHelper');
const { CRATE_CODE, CRATE_EMOJI, findItemById, receiveDroppedItem } = require('../../data/shopItems');
const { findRing } = require('../../data/rings');
const { enabled: zooV2Enabled, storeEquipment } = require('../../utils/zoo/migration');
const { byId: zooSpecies } = require('../../data/zoo/catalog');
const { animalEmoji } = require('../../utils/zoo/discord-emoji');
const { equipment: zooEquipment } = require('../../utils/zoo/rules');
const { transact: zooTransaction, stateOf, receive, savePlayer } = require('../../utils/zoo/store');
const { L } = require('../../utils/i18n');

const MAX_SAFE = Number.MAX_SAFE_INTEGER;
const AFTER = { returnDocument: 'after' };

function updateFailed(message, user) {
  return message.reply(L(user,
    '⚠️ Data ပြောင်းလဲမှု မပြုလုပ်နိုင်ပါ။ လက်ကျန် သို့မဟုတ် ပမာဏကို စစ်ဆေးပါ။',
    '⚠️ Update not applied. Check the balance or amount and try again.'
  ));
}

// Compare-and-set prevents a concurrent change from being overwritten.
async function removeCoins(target, amount) {
  let current = target.dbUser.balance;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!Number.isSafeInteger(current) || current < 0) return null;
    const removed = Math.min(current, amount);
    const updated = await User.findOneAndUpdate(
      { userId: target.id, balance: current },
      { $set: { balance: current - removed } },
      AFTER
    );
    if (updated) return { updated, removed };
    const fresh = await User.findOne({ userId: target.id });
    if (!fresh) return null;
    current = fresh.balance;
  }
  return null;
}

const commands = [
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
      if (!target || !Number.isSafeInteger(amount)) {
        return message.reply(
          L(user, '❌ အသုံးပြုပုံ: `Kaddcoin <@user/ID> <amount>`', '❌ Usage: `Kaddcoin <@user/ID> <amount>`')
        );
      }

      const updated = await User.findOneAndUpdate(
        { userId: target.id, balance: { $gte: 0, $lte: MAX_SAFE - amount } },
        { $inc: { balance: amount } },
        AFTER
      );
      if (!updated) return updateFailed(message, user);

      return message.reply(
        L(
          user,
          `✅ **${target.username}** ထံသို့ **+${amount.toLocaleString()} coins** ထည့်ပေးပြီးပါပြီ! (လက်ကျန်: **${updated.balance.toLocaleString()} coins**)`,
          `✅ Added **+${amount.toLocaleString()} coins** to **${target.username}**! (Balance: **${updated.balance.toLocaleString()} coins**)`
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
      if (!target || !Number.isSafeInteger(amount)) {
        return message.reply(
          L(user, '❌ အသုံးပြုပုံ: `Kremovecoin <@user/ID> <amount>`', '❌ Usage: `Kremovecoin <@user/ID> <amount>`')
        );
      }

      const result = await removeCoins(target, amount);
      if (!result) return updateFailed(message, user);
      const { updated, removed } = result;

      return message.reply(
        L(
          user,
          `✅ **${target.username}** ထံမှ **-${removed.toLocaleString()} coins** နုတ်ယူပြီးပါပြီ! (လက်ကျန်: **${updated.balance.toLocaleString()} coins**)`,
          `✅ Removed **-${removed.toLocaleString()} coins** from **${target.username}**! (Balance: **${updated.balance.toLocaleString()} coins**)`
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
      if (!target || !Number.isSafeInteger(amount)) {
        return message.reply(
          L(user, '❌ အသုံးပြုပုံ: `Ksetcoin <@user/ID> <amount>`', '❌ Usage: `Ksetcoin <@user/ID> <amount>`')
        );
      }

      const updated = await User.findOneAndUpdate(
        { userId: target.id },
        { $set: { balance: amount } },
        AFTER
      );
      if (!updated) return updateFailed(message, user);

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
      if (!target || !Number.isSafeInteger(count)) {
        return message.reply(
          L(user, '❌ အသုံးပြုပုံ: `Kaddcrate <@user/ID> <count>`', '❌ Usage: `Kaddcrate <@user/ID> <count>`')
        );
      }

      const updated = await User.findOneAndUpdate(
        { userId: target.id, $or: [
          { boxes: { $gte: 0, $lte: MAX_SAFE - count } },
          { boxes: { $exists: false } },
        ] },
        { $inc: { boxes: count } },
        AFTER
      );
      if (!updated) return updateFailed(message, user);

      return message.reply(
        L(
          user,
          `${CRATE_EMOJI} **${target.username}** ထံသို့ \`${CRATE_CODE}\` ${CRATE_EMOJI} **+${count.toLocaleString()}** ထည့်ပေးပြီးပါပြီ! (စုစုပေါင်း: **${updated.boxes.toLocaleString()}**)`,
          `${CRATE_EMOJI} Added \`${CRATE_CODE}\` ${CRATE_EMOJI} **+${count.toLocaleString()}** to **${target.username}**! (Total: **${updated.boxes.toLocaleString()}**)`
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
      const useZooV2 = zooV2Enabled() && target?.dbUser.zooV2?.version === 2;
      const id = args[1]?.toLowerCase();
      const animal = useZooV2 && Object.hasOwn(zooSpecies, id) ? zooSpecies[id] : findAnimal(args[1]);
      const qty = args[2] !== undefined ? parseAmount(args[2]) : 1;

      if (!target || !animal || !Number.isSafeInteger(qty)) {
        return message.reply(
          L(
            user,
            '❌ အသုံးပြုပုံ: `Kaddanimal <@user/ID> <animalId> [အရေအတွက်]` (ဥပမာ - `Kaddanimal @user celestiallord 1`)',
            '❌ Usage: `Kaddanimal <@user/ID> <animalId> [qty]` (e.g. `Kaddanimal @user celestiallord 1`)'
          )
        );
      }

      if (useZooV2) {
        if (animal.kind === 'unique' || qty <= 0) return updateFailed(message, user);
        await zooTransaction({ id: `zoo-admin:${message.id}`, actor: message.author.id, kind: 'admin-animal' }, async context => {
          const recipient = await User.findOne({ userId: target.id }).session(context.session);
          receive(stateOf(recipient), animal.id, qty, 'admin', context.at);
          await savePlayer(recipient, context.session);
          return { result: { animal: animal.id, qty } };
        });
        const display = animalEmoji(message.client, animal.id);
        return message.reply(L(user, `${display} ×${qty} ထည့်ပေးပြီးပါပြီ။`, `Granted ${display} ×${qty}.`));
      }
      if (!target.dbUser.zoo) target.dbUser.zoo = {};
      const total = (Number(target.dbUser.zoo[animal.name]) || 0) + qty;
      if (!Number.isSafeInteger(total) || total < 0) return updateFailed(message, user);
      target.dbUser.zoo[animal.name] = total;
      target.dbUser.markModified('zoo');
      syncCollection(target.dbUser);
      syncZooStats(target.dbUser);
      if (!Number.isSafeInteger(target.dbUser.zooCount) || !Number.isSafeInteger(target.dbUser.zooValue)) {
        return updateFailed(message, user);
      }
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

      if (zooV2Enabled() && target.dbUser.zooV2?.version === 2) {
        await zooTransaction({ id: `zoo-admin:${message.id}`, actor: message.author.id, kind: 'admin-equipment' }, async ({ session }) => {
          const recipient = await User.findOne({ userId: target.id }).session(session);
          storeEquipment(stateOf(recipient), item.code, zooEquipment[item.code].durability);
          await savePlayer(recipient, session);
          return { result: { code: item.code } };
        });
        return message.reply(L(user, `${item.code} ထည့်ပေးပြီးပါပြီ။`, `Granted equipment ${item.code}.`));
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

      if (!target || !ring || !Number.isSafeInteger(qty)) {
        return message.reply(
          L(
            user,
            '❌ အသုံးပြုပုံ: `Kaddring <@user/ID> <041-045> [အရေအတွက်]`',
            '❌ Usage: `Kaddring <@user/ID> <041-045> [qty]`'
          )
        );
      }

      target.dbUser.rings = target.dbUser.rings || {};
      const total = (Number(target.dbUser.rings[ring.id]) || 0) + qty;
      if (!Number.isSafeInteger(total) || total < 0) return updateFailed(message, user);
      target.dbUser.rings[ring.id] = total;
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

      if (!target || !['profile', 'p', 'battle', 'b'].includes(type) || !Number.isSafeInteger(lvl) || lvl > 999) {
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

// Reserve the target before fetching its document. This also covers items,
// animals and level changes which use document saves.
module.exports = commands.map(command => ({
  ...command,
  async execute(message, args, user, ...rest) {
    const actor = message.author.id;
    if (!isOwner(actor)) return command.execute(message, args, user, ...rest);

    const raw = String(args[0] || '').trim();
    const match = raw.match(/^<@!?(\d{17,20})>$/) || raw.match(/^(\d{17,20})$/);
    if (!match) return command.execute(message, args, user, ...rest);
    const targetId = match[1];
    const busyReply = () => message.reply(L(user,
      '⏳ ကစားသူသည် အခြားလုပ်ဆောင်ချက် လုပ်နေပါသည်။ ပြီးမှ ထပ်စမ်းပါ။',
      '⏳ This player is busy. Try again after the current action.'
    ));

    // index.js already reserves the actor, including self-targeted commands.
    if (targetId !== actor && processingUsers.has(targetId)) return busyReply();
    const token = activeGambling.acquire(targetId);
    if (!token) return busyReply();
    try {
      return await command.execute(message, args, user, ...rest);
    } finally {
      activeGambling.release(targetId, token);
    }
  },
}));
