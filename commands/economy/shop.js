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

module.exports = [
  // ၁။ ဆိုင်ခန်း ကြည့်ခြင်း (Kshop) — နာမည်မပါ၊ 3-Digit ID + Emoji သီးသန့်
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

      const shopText =
        `**====== 🏪 Keo Shop ======**\n` +
        `${sections.join('\n\n')}\n` +
        `*(ဝယ်ရန်: \`Kbuy <ID>\` | လက်ထပ်ရန်: \`Kmarry @user <ID>\`)*`;

      return message.reply(shopText);
    },
  },

  // ၂။ ပစ္စည်း ဝယ်ယူခြင်း (Kbuy <ID> [အရေအတွက်])
  {
    names: ['buy'],
    async execute(message, args, user) {
      const rawId = args[0] ? args[0].toLowerCase().trim() : null;
      if (!rawId) {
        return message.reply('❌ ပစ္စည်း ID ထည့်ပေးပါ! (`Kshop` တွင် ID များကို ကြည့်ပါ — ဥပမာ `Kbuy 011`)');
      }

      if (normalizeCode(rawId) === CRATE_CODE || rawId === 'lc') {
        return message.reply(`🚫 \`${CRATE_CODE}\` ${CRATE_EMOJI} ကို ဆိုင်မှာ ဝယ်ယူ၍ မရပါ! \`Kdaily\` နှင့် \`Kbattle\` မှသာ ရရှိနိုင်ပါမယ်။`);
      }

      // Marriage Ring ဝယ်ယူခြင်း (Kbuy 041 [အရေအတွက်])
      const targetRing = findRing(rawId);
      if (targetRing) {
        let qty = 1;
        if (args[1] !== undefined) {
          qty = parseInt(args[1], 10);
          if (isNaN(qty) || qty < 1 || qty > 50) {
            return message.reply('❌ ဝယ်ယူမည့် အရေအတွက်ကို **၁ မှ ၅၀** အတွင်း မှန်ကန်စွာ ထည့်ပါ!');
          }
        }

        const totalCost = targetRing.price * qty;
        if (user.balance < totalCost) {
          return message.reply(
            `❌ လက်ကျန်ငွေ မလုံလောက်ပါ! \`${targetRing.code}\` ${targetRing.emoji} ×${qty} အတွက် **${totalCost.toLocaleString()} coins** လိုအပ်ပါတယ်။`
          );
        }

        user.balance -= totalCost;
        user.rings = user.rings || {};
        user.rings[targetRing.id] = (Number(user.rings[targetRing.id]) || 0) + qty;
        user.markModified('rings');
        await user.save();

        return message.reply(
          `🛍️ \`${targetRing.code}\` ${targetRing.emoji} **×${qty}** ကို **${totalCost.toLocaleString()} coins** ဖြင့် ဝယ်ယူပြီးပါပြီ! *(လက်ထပ်ရန်: \`Kmarry @user ${targetRing.code}\`)*`
        );
      }

      const item = findItemById(rawId);
      if (!item || !SHOP_ITEMS.some((s) => s.id === item.id)) {
        return message.reply('❌ ပစ္စည်း ID မှားယွင်းနေပါတယ်။ `Kshop` တွင် စစ်ဆေးပါ။');
      }

      if (!item.shopAvailable) {
        return message.reply(
          `🚫 \`${item.code}\` ${item.emoji} ကို ဆိုင်မှာ ဝယ်ယူ၍ မရပါ! \`Kh\` နှင့် \`Kopen ${CRATE_CODE}\` မှသာ ရရှိနိုင်ပါမယ်။`
        );
      }

      const activeSameType = getActiveItemByType(user, item.type);
      if (activeSameType) {
        const usesLeft =
          user.itemUses && user.itemUses[activeSameType.id] !== undefined
            ? user.itemUses[activeSameType.id]
            : activeSameType.maxUses;
        return message.reply(
          `❌ လက်ရှိ \`${activeSameType.code}\` ${activeSameType.emoji} *(ကျန်: **${usesLeft}/${activeSameType.maxUses}**)* သုံးနေဆဲ ဖြစ်ပါတယ်! အကြိမ်ရေ ကုန်သွားမှ နောက်တစ်ခု ထပ်ဝယ်နိုင်ပါမယ်။`
        );
      }

      if (user.balance < item.price) {
        return message.reply(
          `❌ ပိုက်ဆံ မလုံလောက်ပါ! \`${item.code}\` ${item.emoji} အတွက် **${item.price.toLocaleString()} coins** လိုအပ်ပါတယ်။`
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
        `🎉 \`${item.code}\` ${item.emoji} ကို **${item.price.toLocaleString()} coins** ဖြင့် ဝယ်ယူတပ်ဆင်ပြီးပါပြီ! *(**${item.maxUses}** ကြိမ်)*`
      );
    },
  },

  // ၃။ အိတ်ထဲ သိမ်းထားသော Item ကို ပြောင်းတပ်ဆင်ခြင်း (Kuse <ID> / Kequip <ID>)
  {
    names: ['use', 'equip'],
    async execute(message, args, user) {
      const rawId = args[0] ? args[0].toLowerCase().trim() : null;
      if (!rawId) {
        return message.reply('❌ တပ်ဆင်မယ့် Item ID ထည့်ပေးပါ! (ဥပမာ - `Kuse 015` | အိတ်ထဲကြည့်ရန် `Kinv`)');
      }

      const item = findItemById(rawId);
      if (!item) {
        return message.reply(`❌ \`${rawId}\` ပစ္စည်း ID မတွေ့ပါဘူး! \`Kinv\` တွင် စစ်ဆေးပါ။`);
      }

      // Storage ထဲတွင် item.id ဖြင့် ရှာခြင်း (Legacy ID များပါ စစ်ဆေးနိုင်သည်)
      const storedKey =
        user.storedItems && Number(user.storedItems[item.id]) > 0
          ? item.id
          : Object.keys(user.storedItems || {}).find((k) => {
              const found = findItemById(k);
              return found && found.code === item.code && Number(user.storedItems[k]) > 0;
            });

      if (!storedKey) {
        return message.reply(`❌ သင့်အိတ်ထဲမှာ \`${item.code}\` ${item.emoji} မရှိပါဘူး! \`Kinv\` တွင် စစ်ဆေးပါ။`);
      }

      const storedCount = Number(user.storedItems[storedKey]) || 0;
      const activeSameType = getActiveItemByType(user, item.type);
      if (activeSameType) {
        const usesLeft =
          user.itemUses && user.itemUses[activeSameType.id] !== undefined
            ? user.itemUses[activeSameType.id]
            : activeSameType.maxUses;
        return message.reply(
          `❌ လက်ရှိ \`${activeSameType.code}\` ${activeSameType.emoji} *(ကျန်: **${usesLeft}/${activeSameType.maxUses}**)* သုံးနေဆဲ ဖြစ်ပါတယ်! ကုန်သွားမှ \`Kuse ${item.code}\` ဖြင့် ပြောင်းသုံးနိုင်ပါမယ်။`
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
        `✅ \`${item.code}\` ${item.emoji} ကို တပ်ဆင်အသုံးပြုလိုက်ပါပြီ! *(**${item.maxUses}** ကြိမ်)*`
      );
    },
  },

  // ၄။ ကျောပိုးအိတ် ကြည့်ခြင်း (Kinv / Kinventory / Kbag) — OwO Style Plain Text 4-Column Grid
  {
    names: ['inv', 'inventory', 'bag'],
    async execute(message, args, user) {
      const cells = [];

      // 000 — Lucky Crates
      const crateCount = Number(user.boxes) || 0;
      if (crateCount > 0) {
        cells.push({
          code: CRATE_CODE,
          text: `\`${CRATE_CODE}\` ${CRATE_EMOJI}${toSuperscript(crateCount)}`,
        });
      }

      // 011 - 037 — Stored Hunt Items (Code တူ Legacy Item များရှိပါက ပေါင်းပြမည်)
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

      // 041 - 045 — Owned Marriage Rings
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
            `🎒 သင့်အိတ် (Storage) ထဲမှာ အပိုပစ္စည်း မရှိသေးပါဘူး! *(လက်ရှိတပ်ဆင်ထားသော Item များကို \`Kh\` တွင် ကြည့်နိုင်ပါသည်)*`
          );
        }
        return message.reply('🎒 သင့်ကျောပိုးအိတ်ထဲမှာ ဘာပစ္စည်းမှ မရှိသေးပါဘူး! `Kshop`၊ `Kdaily` သို့မဟုတ် `Kh` မှ ရယူနိုင်ပါတယ်။');
      }

      // 3-Digit ID အစဉ်လိုက် စီပြီး ၁ တန်းလျှင် ၄ ခု (4-Column Grid) ခွဲပြခြင်း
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