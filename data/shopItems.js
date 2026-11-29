// Item Rank ၇ ဆင့် (Rank 1-3 ဆိုင်တွင်ဝယ်နိုင်သည် | Rank 4-7 Khunt နှင့် Kopen 000 မှသာရနိုင်သည်)
const ITEM_RANKS = {
  1: { name: 'Common', emoji: '🟢', dropWeight: 35 },
  2: { name: 'Uncommon', emoji: '🔵', dropWeight: 27 },
  3: { name: 'Rare', emoji: '🟣', dropWeight: 18 },
  4: { name: 'Epic', emoji: '🟠', dropWeight: 10 },
  5: { name: 'Legendary', emoji: '🔴', dropWeight: 6 },
  6: { name: 'Mythical', emoji: '🔮', dropWeight: 3 },
  7: { name: 'Celestial', emoji: '🌌', dropWeight: 1 },
};

const ITEM_TYPE_LABELS = {
  luck: '🍀',
  extra: '🕸️',
  multiplier: '⚡',
};

// ================= CUSTOM EMOJI CONFIG =================
// Discord Application Emojis တင်ပြီးပါက အောက်ပါနေရာများတွင် '<:name:id>' ဖြင့် အစားထိုးနိုင်ပါသည်
const CRATE_CODE = '000';
const CRATE_EMOJI = '🎁';

const ITEM_EMOJIS = {
  // Luck Items (011 - 017) — အရောင်ကွဲ ၇ ခု
  '011': '💚',
  '012': '💙',
  '013': '💜',
  '014': '🧡',
  '015': '❤️',
  '016': '🩷',
  '017': '🌌',

  // Extra Catch Items (021 - 027) — အရောင်ကွဲ ၇ ခု
  '021': '🟢',
  '022': '🔵',
  '023': '🟣',
  '024': '🟠',
  '025': '🔴',
  '026': '🔮',
  '027': '✨',

  // Multiplier Items (031 - 037) — အရောင်ကွဲ ၇ ခု
  '031': '🟩',
  '032': '🟦',
  '033': '🟪',
  '034': '🟧',
  '035': '🟥',
  '036': '🟨',
  '037': '⭐',
};

// အမျိုးအစား ၃ မျိုး × Rank ၇ ဆင့် = စုစုပေါင်း ၂၁ မျိုး (DB Key အဟောင်း မပျက်စေရန် id ကို ထိန်းသိမ်းထားသည်)
const SHOP_ITEMS = [
  // ================= ၁။ Lucky Items (011 - 017) =================
  { id: 'luck1', code: '011', emoji: ITEM_EMOJIS['011'], type: 'luck', rank: 1, shopAvailable: true, price: 500, luckBonus: 4, extraCatch: 0, catchMultiplier: 1, maxUses: 15, shortStat: '+4%' },
  { id: 'luck2', code: '012', emoji: ITEM_EMOJIS['012'], type: 'luck', rank: 2, shopAvailable: true, price: 1800, luckBonus: 8, extraCatch: 0, catchMultiplier: 1, maxUses: 25, shortStat: '+8%' },
  { id: 'luck3', code: '013', emoji: ITEM_EMOJIS['013'], type: 'luck', rank: 3, shopAvailable: true, price: 4500, luckBonus: 12, extraCatch: 0, catchMultiplier: 1, maxUses: 35, shortStat: '+12%' },
  { id: 'luck4', code: '014', emoji: ITEM_EMOJIS['014'], type: 'luck', rank: 4, shopAvailable: false, price: 0, luckBonus: 16, extraCatch: 0, catchMultiplier: 1, maxUses: 50, shortStat: '+16%' },
  { id: 'luck5', code: '015', emoji: ITEM_EMOJIS['015'], type: 'luck', rank: 5, shopAvailable: false, price: 0, luckBonus: 20, extraCatch: 0, catchMultiplier: 1, maxUses: 75, shortStat: '+20%' },
  { id: 'luck6', code: '016', emoji: ITEM_EMOJIS['016'], type: 'luck', rank: 6, shopAvailable: false, price: 0, luckBonus: 25, extraCatch: 0, catchMultiplier: 1, maxUses: 100, shortStat: '+25%' },
  { id: 'luck7', code: '017', emoji: ITEM_EMOJIS['017'], type: 'luck', rank: 7, shopAvailable: false, price: 0, luckBonus: 30, extraCatch: 0, catchMultiplier: 1, maxUses: 150, shortStat: '+30%' },

  // ================= ၂။ Extra Catch Items (021 - 027) =================
  { id: 'net1', code: '021', emoji: ITEM_EMOJIS['021'], type: 'extra', rank: 1, shopAvailable: true, price: 600, luckBonus: 0, extraCatch: 1, catchMultiplier: 1, maxUses: 15, shortStat: '+1' },
  { id: 'net2', code: '022', emoji: ITEM_EMOJIS['022'], type: 'extra', rank: 2, shopAvailable: true, price: 1800, luckBonus: 0, extraCatch: 1, catchMultiplier: 1, maxUses: 25, shortStat: '+1' },
  { id: 'net3', code: '023', emoji: ITEM_EMOJIS['023'], type: 'extra', rank: 3, shopAvailable: true, price: 4800, luckBonus: 0, extraCatch: 2, catchMultiplier: 1, maxUses: 35, shortStat: '+2' },
  { id: 'net4', code: '024', emoji: ITEM_EMOJIS['024'], type: 'extra', rank: 4, shopAvailable: false, price: 0, luckBonus: 0, extraCatch: 2, catchMultiplier: 1, maxUses: 50, shortStat: '+2' },
  { id: 'net5', code: '025', emoji: ITEM_EMOJIS['025'], type: 'extra', rank: 5, shopAvailable: false, price: 0, luckBonus: 0, extraCatch: 3, catchMultiplier: 1, maxUses: 75, shortStat: '+3' },
  { id: 'net6', code: '026', emoji: ITEM_EMOJIS['026'], type: 'extra', rank: 6, shopAvailable: false, price: 0, luckBonus: 0, extraCatch: 3, catchMultiplier: 1, maxUses: 100, shortStat: '+3' },
  { id: 'net7', code: '027', emoji: ITEM_EMOJIS['027'], type: 'extra', rank: 7, shopAvailable: false, price: 0, luckBonus: 0, extraCatch: 4, catchMultiplier: 1, maxUses: 150, shortStat: '+4' },

  // ================= ၃။ Multiplier Items (031 - 037) =================
  { id: 'x1', code: '031', emoji: ITEM_EMOJIS['031'], type: 'multiplier', rank: 1, shopAvailable: true, price: 1000, luckBonus: 0, extraCatch: 0, catchMultiplier: 2, maxUses: 15, shortStat: '2x' },
  { id: 'x2', code: '032', emoji: ITEM_EMOJIS['032'], type: 'multiplier', rank: 2, shopAvailable: true, price: 2800, luckBonus: 0, extraCatch: 0, catchMultiplier: 2, maxUses: 25, shortStat: '2x' },
  { id: 'x3', code: '033', emoji: ITEM_EMOJIS['033'], type: 'multiplier', rank: 3, shopAvailable: true, price: 6500, luckBonus: 0, extraCatch: 0, catchMultiplier: 2, maxUses: 35, shortStat: '2x' },
  { id: 'x4', code: '034', emoji: ITEM_EMOJIS['034'], type: 'multiplier', rank: 4, shopAvailable: false, price: 0, luckBonus: 0, extraCatch: 0, catchMultiplier: 2, maxUses: 50, shortStat: '2x' },
  { id: 'x5', code: '035', emoji: ITEM_EMOJIS['035'], type: 'multiplier', rank: 5, shopAvailable: false, price: 0, luckBonus: 0, extraCatch: 0, catchMultiplier: 2, maxUses: 75, shortStat: '2x' },
  { id: 'x6', code: '036', emoji: ITEM_EMOJIS['036'], type: 'multiplier', rank: 6, shopAvailable: false, price: 0, luckBonus: 0, extraCatch: 0, catchMultiplier: 2, maxUses: 100, shortStat: '2x' },
  { id: 'x7', code: '037', emoji: ITEM_EMOJIS['037'], type: 'multiplier', rank: 7, shopAvailable: false, price: 0, luckBonus: 0, extraCatch: 0, catchMultiplier: 2, maxUses: 150, shortStat: '2x' },
];

// Database ထဲတွင် ကျန်ရှိနေနိုင်သော အဟောင်း Hunt Item ID များ
const LEGACY_ITEMS = {
  bow: { id: 'bow', code: '011', emoji: ITEM_EMOJIS['011'], type: 'luck', rank: 1, luckBonus: 4, extraCatch: 0, catchMultiplier: 1, maxUses: 15, shortStat: '+4%' },
  bow1: { id: 'bow1', code: '011', emoji: ITEM_EMOJIS['011'], type: 'luck', rank: 1, luckBonus: 4, extraCatch: 0, catchMultiplier: 1, maxUses: 15, shortStat: '+4%' },
  bow2: { id: 'bow2', code: '012', emoji: ITEM_EMOJIS['012'], type: 'luck', rank: 2, luckBonus: 8, extraCatch: 0, catchMultiplier: 1, maxUses: 25, shortStat: '+8%' },
  rifle: { id: 'rifle', code: '013', emoji: ITEM_EMOJIS['013'], type: 'luck', rank: 3, luckBonus: 12, extraCatch: 0, catchMultiplier: 1, maxUses: 25, shortStat: '+12%' },
  rifle3: { id: 'rifle3', code: '013', emoji: ITEM_EMOJIS['013'], type: 'luck', rank: 3, luckBonus: 12, extraCatch: 0, catchMultiplier: 1, maxUses: 35, shortStat: '+12%' },
  charm: { id: 'charm', code: '015', emoji: ITEM_EMOJIS['015'], type: 'luck', rank: 5, luckBonus: 20, extraCatch: 0, catchMultiplier: 1, maxUses: 40, shortStat: '+20%' },
  charm5: { id: 'charm5', code: '015', emoji: ITEM_EMOJIS['015'], type: 'luck', rank: 5, luckBonus: 20, extraCatch: 0, catchMultiplier: 1, maxUses: 75, shortStat: '+20%' },
  net: { id: 'net', code: '021', emoji: ITEM_EMOJIS['021'], type: 'extra', rank: 1, luckBonus: 0, extraCatch: 1, catchMultiplier: 1, maxUses: 20, shortStat: '+1' },
  cage: { id: 'cage', code: '031', emoji: ITEM_EMOJIS['031'], type: 'multiplier', rank: 1, luckBonus: 0, extraCatch: 0, catchMultiplier: 2, maxUses: 15, shortStat: '2x' },
  cage6: { id: 'cage6', code: '036', emoji: ITEM_EMOJIS['036'], type: 'multiplier', rank: 6, luckBonus: 0, extraCatch: 0, catchMultiplier: 2, maxUses: 100, shortStat: '2x' },
  orb7: { id: 'orb7', code: '037', emoji: ITEM_EMOJIS['037'], type: 'multiplier', rank: 7, luckBonus: 0, extraCatch: 0, catchMultiplier: 2, maxUses: 150, shortStat: '2x' },
};

const SUPERSCRIPT_DIGITS = ['⁰', '¹', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹'];

// OwO စတိုင် ညာဘက်အပေါ် ဂဏန်းသေး (ဥပမာ - 6 -> ⁰⁶, 14 -> ¹⁴)
function toSuperscript(num) {
  const n = Math.max(0, Math.floor(Number(num) || 0));
  const str = n < 10 ? `0${n}` : String(n);
  return str
    .split('')
    .map((ch) => SUPERSCRIPT_DIGITS[Number(ch)] || ch)
    .join('');
}

// ဂဏန်း ၁–၃ လုံးကို 3-Digit ID သို့ ပြောင်းပေးခြင်း (ဥပမာ - 11 -> 011, 0 -> 000)
function normalizeCode(raw) {
  if (raw === undefined || raw === null) return '';
  const str = String(raw).trim().toLowerCase();
  if (/^\d{1,3}$/.test(str)) {
    return str.padStart(3, '0');
  }
  return str;
}

// Item ကို `011` 💎 ပုံစံ အတိုဖော်ပြခြင်း
function formatItemTag(item) {
  return `\`${item.code}\` ${item.emoji}`;
}

// 3-Digit ID (011 / 11) သို့မဟုတ် ID အဟောင်း (luck1) ဖြင့် ရှာဖွေခြင်း
function findItemById(query) {
  if (!query) return null;
  const key = String(query).toLowerCase().trim();
  const code = normalizeCode(key);
  return (
    SHOP_ITEMS.find((i) => i.code === code || i.id === key) ||
    LEGACY_ITEMS[key] ||
    null
  );
}

// သတ်မှတ်ထားသော အမျိုးအစား (luck / extra / multiplier) ထဲမှ လက်ရှိတပ်ဆင်သုံးနေသော Item ကို ရှာခြင်း
function getActiveItemByType(user, type) {
  for (const id of user.items || []) {
    const info = findItemById(id);
    if (info && info.type === type) {
      return info;
    }
  }
  return null;
}

// Rank 1 မှ 7 အတွင်း Random Hunt Item တစ်ခု ကျပန်းရွေးချယ်ပေးမည့် Function
function rollRandomItem() {
  const weighted = SHOP_ITEMS.map((item) => {
    const rankWeight = ITEM_RANKS[item.rank]?.dropWeight || 10;
    return { item, weight: rankWeight };
  });
  const totalWeight = weighted.reduce((sum, entry) => sum + entry.weight, 0);
  let roll = Math.random() * totalWeight;
  let acc = 0;

  for (const entry of weighted) {
    acc += entry.weight;
    if (roll <= acc) return entry.item;
  }
  return weighted[0].item;
}

// Drop မှ ရရှိသော Item ကို ထည့်ပေးခြင်း (Slot လွတ်နေရင် တန်းတပ်ပေးမည်၊ သုံးနေဆဲရှိရင် အိတ်ထဲ သိမ်းမည်)
function receiveDroppedItem(user, item) {
  if (!user.items) user.items = [];
  if (!user.itemUses) user.itemUses = {};
  if (!user.storedItems) user.storedItems = {};

  const activeSameType = getActiveItemByType(user, item.type);
  if (!activeSameType) {
    user.items.push(item.id);
    user.itemUses[item.id] = item.maxUses;
    user.markModified('itemUses');
    return { equipped: true, uses: item.maxUses };
  }
  user.storedItems[item.id] = (user.storedItems[item.id] || 0) + 1;
  user.markModified('storedItems');
  return { equipped: false, activeItem: activeSameType };
}

// အမဲလိုက်ရာတွင် အမျိုးအစား ၃ မျိုးလုံးမှ တပ်ဆင်ထားသော Item တစ်ခုစီကိုသာ ရယူခြင်း
function getActiveHuntItems(user) {
  return {
    luck: getActiveItemByType(user, 'luck'),
    extra: getActiveItemByType(user, 'extra'),
    multiplier: getActiveItemByType(user, 'multiplier'),
  };
}

// အသုံးပြုလိုက်သော Active Item များ၏ အကြိမ်ရေကို ၁ ကြိမ်စီ လျှော့ချခြင်း
function consumeActiveHuntItems(user, activeMap) {
  if (!user.items || user.items.length === 0) return '';
  if (!user.itemUses) user.itemUses = {};

  const brokenMessages = [];
  const usedItems = [activeMap.luck, activeMap.extra, activeMap.multiplier].filter(Boolean);

  for (const itemInfo of usedItems) {
    if (!user.items.includes(itemInfo.id)) continue;
    const currentUses = user.itemUses[itemInfo.id] !== undefined ? user.itemUses[itemInfo.id] : itemInfo.maxUses;
    const remaining = currentUses - 1;

    if (remaining <= 0) {
      user.items = user.items.filter((id) => id !== itemInfo.id);
      delete user.itemUses[itemInfo.id];
      brokenMessages.push(`⚠️ \`${itemInfo.code}\` ${itemInfo.emoji} အကြိမ်ရေ ကုန်သွား၍ ပျက်စီးသွားပါပြီ!`);
    } else {
      user.itemUses[itemInfo.id] = remaining;
    }
  }

  user.markModified('itemUses');
  return brokenMessages.length > 0 ? `\n${brokenMessages.join('\n')}` : '';
}

module.exports = {
  ITEM_RANKS,
  ITEM_TYPE_LABELS,
  CRATE_CODE,
  CRATE_EMOJI,
  ITEM_EMOJIS,
  SHOP_ITEMS,
  toSuperscript,
  normalizeCode,
  formatItemTag,
  findItemById,
  getActiveItemByType,
  rollRandomItem,
  receiveDroppedItem,
  getActiveHuntItems,
  consumeActiveHuntItems,
};