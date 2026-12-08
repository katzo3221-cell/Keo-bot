const { EmbedBuilder } = require('discord.js');
const { COLORS } = require('../../utils/ui');
const {
  CRATE_CODE,
  CRATE_EMOJI,
  SHOP_ITEMS,
  toSuperscript,
  normalizeCode,
  findItemById,
  getActiveItemByType,
} = require('../../data/shopItems');
const { RINGS, findRing } = require('../../data/rings');
const { L } = require('../../utils/i18n');

module.exports = [
  // ၁။ ဆိုင်ခန်း ကြည့်ခြင်း (Kshop) — 3-Digit ID + Emoji သီးသန့်
  {
    names: ['shop'],
    async execute(message, args, user) {
      const shopOnlyItems = SHOP_ITEMS.filter((item) => item.shopAvailable);
      const groups = [
        { type: 'luck', header: '🍀 **Luck**' },
        { type: 'extra', header: '🕸️ **Extra**' },
        { type: 'multiplier', header: '⚡ **Multiplier**' },
      ];

      const sections = groups.map((g) => {
        const rows = shopOnlyItems
          .filter((item) => item.type === g.type)
          .map((item) => {
            let status = `💰 **${item.price.toLocaleString()}**`;
            if ((user.items || []).includes(item.id)) {
              const left =
                user.itemUses && user.itemUses[item.id] !== undefined
                  ? user.itemUses[item.id]
                  : item.maxUses;
              status = `✅ \`${left}/${item.maxUses}\``;
            }
            return `\`${item.code}\` ${item.emoji} **${item.shortStat}** \`(${item.maxUses})\` — ${status}`;
          })
          .join('\n');
        return `${g.header}\n${rows}`;
      });

      const ringRows = RINGS.map((r) => {
        const owned = Number((user.rings && user.rings[r.id]) || 0);
        const ownedTag = owned > 0 ? ` \`×${owned}\`` : '';
        return `\`${r.code}\` ${r.emoji} — 💰 **${r.price.toLocaleString()}**${ownedTag}`;
      }).join('\n');

      sections.push(`💍 **Rings**\n${ringRows}`);

      const footerHint = L(
        user,
        '*(ဝယ်ရန်: `Kbuy <ID>` | လက်ထပ်ရန်: `Kmarry @user <ID>`)*',
        '*(Buy: `Kbuy <ID>` | Marry: `Kmarry @user <ID>`)*'
      );

      const embed = new EmbedBuilder().setColor(COLORS.economy).setTitle('✦ KEO MARKET').setDescription(`💰 **${(user.balance || 0).toLocaleString()} coins**\n${footerHint}`).setFooter({ text: 'KEO SHOP • Item ID • Uses • Price' });
      for (const section of sections) {
        const [name, ...rows] = section.split('\n');
        let chunk = '';
        for (const row of rows) {
          if (chunk.length + row.length + 1 > 1024) { embed.addFields({ name, value: chunk }); chunk = ''; }
          chunk += (chunk ? '\n' : '') + row;
        }
        if (chunk) embed.addFields({ name, value: chunk });
      }
      return message.reply({ embeds: [embed] });
    },
  },

  // ၂။ ပစ္စည်း ဝယ်ယူခြင်း (Kbuy <ID> [qty])
  {
    names: ['buy'],
    async execute(message, args, user) {
      const rawId = args[0] ? args[0].toLowerCase().trim() : null;
      if (!rawId) {
        return message.reply(
          L(
            user,
            '❌ ပစ္စည်း ID ထည့်ပေးပါ! (`Kshop` တွင် ID များကို ကြည့်ပါ — ဥပမာ `Kbuy 011`)',
            '❌ Please enter an item ID! (Check `Kshop` — e.g. `Kbuy 011`)'
          )
        );
      }

      if (normalizeCode(rawId) === CRATE_CODE || rawId === 'lc') {
        return message.reply(
          L(
            user,
            `🚫 \`${CRATE_CODE}\` ${CRATE_EMOJI} ကို ဆိုင်မှာ ဝယ်ယူ၍ မရပါ! \`Kdaily\` နှင့် \`Kbattle\` မှသာ ရရှိနိုင်ပါမယ်။`,
            `🚫 \`${CRATE_CODE}\` ${CRATE_EMOJI} cannot be bought! Get it from \`Kdaily\` and \`Kbattle\`.`
          )
        );
      }

      // Marriage Ring ဝယ်ယူခြင်း (Kbuy 041 [qty])
      const targetRing = findRing(rawId);
      if (targetRing) {
        let qty = 1;
        if (args[1] !== undefined) {
          qty = parseInt(args[1], 10);
          if (isNaN(qty) || qty < 1 || qty > 50) {
            return message.reply(
              L(
                user,
                '❌ ဝယ်ယူမည့် အရေအတွက်ကို **၁ မှ ၅၀** အတွင်း မှန်ကန်စွာ ထည့်ပါ!',
                '❌ Please enter a valid quantity between **1 and 50**!'
              )
            );
          }
        }

        const totalCost = targetRing.price * qty;
        if (user.balance < totalCost) {
          return message.reply(
            L(
              user,
              `❌ လက်ကျန်ငွေ မလုံလောက်ပါ! \`${targetRing.code}\` ${targetRing.emoji} ×${qty} အတွက် **${totalCost.toLocaleString()} coins** လိုအပ်ပါတယ်။`,
              `❌ Insufficient balance! You need **${totalCost.toLocaleString()} coins** for \`${targetRing.code}\` ${targetRing.emoji} ×${qty}.`
            )
          );
        }

        user.balance -= totalCost;
        user.rings = user.rings || {};
        user.rings[targetRing.id] = (Number(user.rings[targetRing.id]) || 0) + qty;
        user.markModified('rings');
        await user.save();

        return message.reply(
          L(
            user,
            `🛍️ \`${targetRing.code}\` ${targetRing.emoji} **×${qty}** ကို **${totalCost.toLocaleString()} coins** ဖြင့် ဝယ်ယူပြီးပါပြီ! *(လက်ထပ်ရန်: \`Kmarry @user ${targetRing.code}\`)*`,
            `🛍️ Bought \`${targetRing.code}\` ${targetRing.emoji} **×${qty}** for **${totalCost.toLocaleString()} coins**! *(Marry: \`Kmarry @user ${targetRing.code}\`)*`
          )
        );
      }

      const item = findItemById(rawId);
      if (!item || !SHOP_ITEMS.some((s) => s.id === item.id)) {
        return message.reply(
          L(
            user,
            '❌ ပစ္စည်း ID မှားယွင်းနေပါတယ်။ `Kshop` တွင် စစ်ဆေးပါ။',
            '❌ Invalid item ID. Check `Kshop`.'
          )
        );
      }

      if (!item.shopAvailable) {
        return message.reply(
          L(
            user,
            `🚫 \`${item.code}\` ${item.emoji} ကို ဆိုင်မှာ ဝယ်ယူ၍ မရပါ! \`Kh\` နှင့် \`Kopen ${CRATE_CODE}\` မှသာ ရရှိနိုင်ပါမယ်။`,
            `🚫 \`${item.code}\` ${item.emoji} cannot be bought in the shop! Find it via \`Kh\` or \`Kopen ${CRATE_CODE}\`.`
          )
        );
      }

      const activeSameType = getActiveItemByType(user, item.type);
      if (activeSameType) {
        const usesLeft =
          user.itemUses && user.itemUses[activeSameType.id] !== undefined
            ? user.itemUses[activeSameType.id]
            : activeSameType.maxUses;
        return message.reply(
          L(
            user,
            `❌ လက်ရှိ \`${activeSameType.code}\` ${activeSameType.emoji} *(ကျန်: **${usesLeft}/${activeSameType.maxUses}**)* သုံးနေဆဲ ဖြစ်ပါတယ်! အကြိမ်ရေ ကုန်သွားမှ နောက်တစ်ခု ထပ်ဝယ်နိုင်ပါမယ်။`,
            `❌ You already have \`${activeSameType.code}\` ${activeSameType.emoji} equipped *(left: **${usesLeft}/${activeSameType.maxUses}**)*! Wait until it breaks before buying another.`
          )
        );
      }

      if (user.balance < item.price) {
        return message.reply(
          L(
            user,
            `❌ ပိုက်ဆံ မလုံလောက်ပါ! \`${item.code}\` ${item.emoji} အတွက် **${item.price.toLocaleString()} coins** လိုအပ်ပါတယ်။`,
            `❌ Insufficient balance! You need **${item.price.toLocaleString()} coins** for \`${item.code}\` ${item.emoji}.`
          )
        );
      }

      user.balance -= item.price;
      if (!user.items) user.items = [];
      if (!user.itemUses) user.itemUses = {};
      user.items.push(item.id);
      user.itemUses[item.id] = item.maxUses;
      user.markModified('itemUses');
      await user.save();

      return message.reply(
        L(
          user,
          `🎉 \`${item.code}\` ${item.emoji} ကို **${item.price.toLocaleString()} coins** ဖြင့် ဝယ်ယူတပ်ဆင်ပြီးပါပြီ! *(**${item.maxUses}** ကြိမ်)*`,
          `🎉 Bought and equipped \`${item.code}\` ${item.emoji} for **${item.price.toLocaleString()} coins**! *(**${item.maxUses}** uses)*`
        )
      );
    },
  },

  // ၃။ အိတ်ထဲ သိမ်းထားသော Item ကို ပြောင်းတပ်ဆင်ခြင်း (Kuse <ID> / Kequip <ID>)
  {
    names: ['use', 'equip'],
    async execute(message, args, user) {
      const rawId = args[0] ? args[0].toLowerCase().trim() : null;
      if (!rawId) {
        return message.reply(
          L(
            user,
            '❌ တပ်ဆင်မယ့် Item ID ထည့်ပေးပါ! (ဥပမာ - `Kuse 015` | အိတ်ထဲကြည့်ရန် `Kinv`)',
            '❌ Please enter an item ID to equip! (e.g. `Kuse 015` | Check `Kinv`)'
          )
        );
      }

      const item = findItemById(rawId);
      if (!item) {
        return message.reply(
          L(
            user,
            `❌ \`${rawId}\` ပစ္စည်း ID မတွေ့ပါဘူး! \`Kinv\` တွင် စစ်ဆေးပါ။`,
            `❌ Item ID \`${rawId}\` not found! Check \`Kinv\`.`
          )
        );
      }

      const storedKey =
        user.storedItems && Number(user.storedItems[item.id]) > 0
          ? item.id
          : Object.keys(user.storedItems || {}).find((k) => {
              const found = findItemById(k);
              return found && found.code === item.code && Number(user.storedItems[k]) > 0;
            });

      if (!storedKey) {
        return message.reply(
          L(
            user,
            `❌ သင့်အိတ်ထဲမှာ \`${item.code}\` ${item.emoji} မရှိပါဘူး! \`Kinv\` တွင် စစ်ဆေးပါ။`,
            `❌ You don't have \`${item.code}\` ${item.emoji} in your inventory! Check \`Kinv\`.`
          )
        );
      }

      const storedCount = Number(user.storedItems[storedKey]) || 0;
      const activeSameType = getActiveItemByType(user, item.type);
      if (activeSameType) {
        const usesLeft =
          user.itemUses && user.itemUses[activeSameType.id] !== undefined
            ? user.itemUses[activeSameType.id]
            : activeSameType.maxUses;
        return message.reply(
          L(
            user,
            `❌ လက်ရှိ \`${activeSameType.code}\` ${activeSameType.emoji} *(ကျန်: **${usesLeft}/${activeSameType.maxUses}**)* သုံးနေဆဲ ဖြစ်ပါတယ်! ကုန်သွားမှ \`Kuse ${item.code}\` ဖြင့် ပြောင်းသုံးနိုင်ပါမယ်။`,
            `❌ You already have \`${activeSameType.code}\` ${activeSameType.emoji} equipped *(left: **${usesLeft}/${activeSameType.maxUses}**)*! Wait until it runs out to use \`Kuse ${item.code}\`.`
          )
        );
      }

      if (storedCount - 1 <= 0) {
        delete user.storedItems[storedKey];
      } else {
        user.storedItems[storedKey] = storedCount - 1;
      }
      user.markModified('storedItems');

      if (!user.items) user.items = [];
      if (!user.itemUses) user.itemUses = {};
      user.items.push(item.id);
      user.itemUses[item.id] = item.maxUses;
      user.markModified('itemUses');

      await user.save();

      return message.reply(
        L(
          user,
          `✅ \`${item.code}\` ${item.emoji} ကို တပ်ဆင်အသုံးပြုလိုက်ပါပြီ! *(**${item.maxUses}** ကြိမ်)*`,
          `✅ Equipped \`${item.code}\` ${item.emoji}! *(**${item.maxUses}** uses)*`
        )
      );
    },
  },

  // ၄။ ကျောပိုးအိတ် ကြည့်ခြင်း (Kinv / Kinventory / Kbag) — OwO Style Plain Text 4-Column Grid
  {
    names: ['inv', 'inventory', 'bag'],
    async execute(message, args, user) {
      const cells = [];

      const crateCount = Number(user.boxes) || 0;
      if (crateCount > 0) {
        cells.push({
          code: CRATE_CODE,
          text: `\`${CRATE_CODE}\` ${CRATE_EMOJI}${toSuperscript(crateCount)}`,
        });
      }

      const mergedStored = new Map();
      for (const [rawKey, rawCount] of Object.entries(user.storedItems || {})) {
        const count = Number(rawCount) || 0;
        if (count <= 0) continue;
        const info = findItemById(rawKey);
        if (!info) continue;
        const prev = mergedStored.get(info.code);
        if (prev) {
          prev.count += count;
        } else {
          mergedStored.set(info.code, { code: info.code, emoji: info.emoji, count });
        }
      }

      for (const entry of mergedStored.values()) {
        cells.push({
          code: entry.code,
          text: `\`${entry.code}\` ${entry.emoji}${toSuperscript(entry.count)}`,
        });
      }

      for (const r of RINGS) {
        const count = Number(user.rings?.[r.id]) || 0;
        if (count > 0) {
          cells.push({
            code: r.code,
            text: `\`${r.code}\` ${r.emoji}${toSuperscript(count)}`,
          });
        }
      }

      if (cells.length === 0) {
        const hasActive = (user.items || []).length > 0;
        if (hasActive) {
          return message.reply(
            L(
              user,
              '🎒 သင့်အိတ် (Storage) ထဲမှာ အပိုပစ္စည်း မရှိသေးပါဘူး! *(လက်ရှိတပ်ဆင်ထားသော Item များကို `Kh` တွင် ကြည့်နိုင်ပါသည်)*',
              '🎒 Your inventory storage is empty! *(Check your equipped items with `Kh`)*'
            )
          );
        }
        return message.reply(
          L(
            user,
            '🎒 သင့်ကျောပိုးအိတ်ထဲမှာ ဘာပစ္စည်းမှ မရှိသေးပါဘူး! `Kshop`၊ `Kdaily` သို့မဟုတ် `Kh` မှ ရယူနိုင်ပါတယ်။',
            '🎒 Your inventory is empty! Get items from `Kshop`, `Kdaily`, or `Kh`.'
          )
        );
      }

      cells.sort((a, b) => a.code.localeCompare(b.code));

      const rows = [];
      for (let i = 0; i < cells.length; i += 4) {
        rows.push(cells.slice(i, i + 4).map((c) => c.text).join('  '));
      }

      const header = `**====== ${message.author.username}'s Inventory ======**`;
      return message.reply(`${header}\n${rows.join('\n')}`);
    },
  },
];