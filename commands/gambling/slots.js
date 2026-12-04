const { getUser } = require('../../models/User');
const { activeGambling, sleep, validateBet } = require('../../utils/gamblingState');
const { L } = require('../../utils/i18n');

// Discord Application Animated Emoji (e.g. '<a:slot_spin:1234567890123456789>') or fallback emoji
const SPIN_EMOJI = '🔄';
const WILD = '🌟';
const MAX_BET = 250000;

const SYMBOLS = [
  { key: 'seven', emoji: '7️⃣', mult: 20, mm: 'ဂျက်ပေါ့ (7️⃣)', en: 'JACKPOT (7️⃣)' },
  { key: 'diamond', emoji: '💎', mult: 10, mm: 'စိန်တုံး (💎)', en: 'DIAMOND (💎)' },
  { key: 'bell', emoji: '🔔', mult: 6, mm: 'ခေါင်းလောင်း (🔔)', en: 'BELL (🔔)' },
  { key: 'melon', emoji: '🍉', mult: 4, mm: 'ဖရဲသီး (🍉)', en: 'MELON (🍉)' },
  { key: 'grape', emoji: '🍇', mult: 3, mm: 'စပျစ်သီး (🍇)', en: 'GRAPE (🍇)' },
  { key: 'lemon', emoji: '🍋', mult: 2, mm: 'သံပရာသီး (🍋)', en: 'LEMON (🍋)' },
  { key: 'cherry', emoji: '🍒', mult: 1.5, mm: 'ချယ်ရီသီး (🍒)', en: 'CHERRY (🍒)' },
];

const HIGH_SYMBOLS = SYMBOLS.slice(0, 3); // 7️⃣, 💎, 🔔
const LOW_SYMBOLS = SYMBOLS.slice(3);     // 🍉, 🍇, 🍋, 🍒

const slotStates = new Map();
const MAX_STATES = 2000;

function getSlotState(userId) {
  if (!slotStates.has(userId)) {
    if (slotStates.size >= MAX_STATES) {
      slotStates.delete(slotStates.keys().next().value);
    }
    slotStates.set(userId, { fever: 0, feverBetSum: 0, recent: [] });
  }
  return slotStates.get(userId);
}

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function shuffle3(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function makeTripleReels(sym) {
  if (sym.key !== 'seven' && Math.random() < 0.25) {
    return shuffle3([sym.emoji, sym.emoji, WILD]);
  }
  return [sym.emoji, sym.emoji, sym.emoji];
}

function makePairReels(sym) {
  const other = pickRandom(SYMBOLS.filter((s) => s.key !== sym.key));
  const second = Math.random() < 0.2 ? WILD : sym.emoji;
  return shuffle3([sym.emoji, second, other.emoji]);
}

function makeLossReels() {
  const pool = [...SYMBOLS].sort(() => Math.random() - 0.5);
  return [pool[0].emoji, pool[1].emoji, pool[2].emoji];
}

function rollSlotOutcome(isFever) {
  const table = isFever
    ? [
        { type: 'triple', sym: SYMBOLS[0], weight: 2.0 },
        { type: 'triple', sym: SYMBOLS[1], weight: 5.0 },
        { type: 'triple', sym: SYMBOLS[2], weight: 10.0 },
        { type: 'triple', sym: SYMBOLS[3], weight: 15.0 },
        { type: 'triple', sym: SYMBOLS[4], weight: 20.0 },
        { type: 'triple', sym: SYMBOLS[5], weight: 25.0 },
        { type: 'triple', sym: SYMBOLS[6], weight: 23.0 },
      ]
    : [
        { type: 'triple', sym: SYMBOLS[0], weight: 0.4 },
        { type: 'triple', sym: SYMBOLS[1], weight: 0.8 },
        { type: 'triple', sym: SYMBOLS[2], weight: 1.5 },
        { type: 'triple', sym: SYMBOLS[3], weight: 2.8 },
        { type: 'triple', sym: SYMBOLS[4], weight: 4.5 },
        { type: 'triple', sym: SYMBOLS[5], weight: 7.0 },
        { type: 'triple', sym: SYMBOLS[6], weight: 9.0 },
        { type: 'highPair', weight: 8.0 },
        { type: 'lowPair', weight: 14.0 },
        { type: 'loss', weight: 52.0 },
      ];

  const total = table.reduce((sum, item) => sum + item.weight, 0);
  let r = Math.random() * total;
  let picked = table[table.length - 1];
  for (const item of table) {
    r -= item.weight;
    if (r <= 0) {
      picked = item;
      break;
    }
  }

  if (picked.type === 'triple') {
    return {
      kind: 'triple',
      sym: picked.sym,
      mult: picked.sym.mult,
      reels: makeTripleReels(picked.sym),
    };
  }
  if (picked.type === 'highPair') {
    const sym = pickRandom(HIGH_SYMBOLS);
    return { kind: 'highPair', sym, mult: 1.2, reels: makePairReels(sym) };
  }
  if (picked.type === 'lowPair') {
    const sym = pickRandom(LOW_SYMBOLS);
    return { kind: 'lowPair', sym, mult: 0.75, reels: makePairReels(sym) };
  }
  return { kind: 'loss', sym: null, mult: 0, reels: makeLossReels() };
}

function formatFeverBar(fever) {
  const filled = Math.min(5, Math.max(0, fever));
  return '🔥'.repeat(filled) + '▫️'.repeat(5 - filled) + ` (${filled}/5)`;
}

module.exports = [
  // Slots ကစားခြင်း (Ks / Kslots) — Option 1: 1-Row Spin GIF + Tiered Multipliers + Fever Meter
  {
    names: ['s', 'slots'],
    async execute(message, args, user) {
      if (activeGambling.has(message.author.id)) {
        return message.reply(
          L(
            user,
            '🎲 သင်သည် လောင်းကစားပွဲတစ်ခု ကစားနေဆဲ ဖြစ်ပါတယ်! အရင်ပွဲ ပြီးအောင် စောင့်ပါ။',
            '🎲 You already have an active gambling game! Finish it first.'
          )
        );
      }

      const { bet, error } = validateBet(
        args[0],
        user.balance,
        L(user, 'ဥပမာ - `Kslots 100` သို့မဟုတ် `Kslots all`', 'e.g. `Kslots 100` or `Kslots all`'),
        user
      );
      if (error) return message.reply(error);

      activeGambling.add(message.author.id);
      try {
        const currentUser = await getUser(message.author.id, message.author.username);
        if (currentUser.balance < bet) {
          return message.reply(L(user, '❌ လက်ကျန်ငွေ မလုံလောက်ပါ!', '❌ Insufficient balance!'));
        }

        currentUser.balance -= bet;
        await currentUser.save();

        const state = getSlotState(message.author.id);
        let isFever = false;
        let feverNote = '';

        if (state.fever >= 5) {
          const maxFeverBet = Math.max(100, (state.feverBetSum / 5) * 2.5);
          if (bet <= maxFeverBet) {
            isFever = true;
            state.fever = 0;
            state.feverBetSum = 0;
          } else {
            feverNote = L(
              user,
              `\n*(ℹ️ Fever သုံးရန် **${Math.floor(maxFeverBet).toLocaleString()} coins** အောက် လောင်းပါ — Fever သိမ်းထားပါတယ်)*`,
              `\n*(ℹ️ Bet ≤ **${Math.floor(maxFeverBet).toLocaleString()} coins** to trigger saved Fever Spin)*`
            );
          }
        }

        const outcome = rollSlotOutcome(isFever);
        const [slot1, slot2, slot3] = outcome.reels;
        const payout = Math.floor(bet * outcome.mult);

        if (outcome.kind === 'loss') {
          if (state.fever < 5) {
            state.fever += 1;
            state.feverBetSum += bet;
          }
          state.recent.push('❌');
        } else if (outcome.kind === 'lowPair') {
          state.recent.push('🛡️');
        } else {
          state.recent.push(outcome.sym.emoji);
        }
        if (state.recent.length > 10) state.recent.shift();

        const header = isFever
          ? L(user, '🔥 **FEVER SPIN!**', '🔥 **FEVER SPIN!**')
          : L(user, '*Slot စက်လှည့်နေပါသည်...*', '*Spinning the slots...*');

        const msg = await message.reply(
          `🎰 **[ ${SPIN_EMOJI} | ${SPIN_EMOJI} | ${SPIN_EMOJI} ]** 🎰\n${header}`
        );

        await sleep(650);
        await msg.edit(
          `🎰 **[ ${slot1} | ${SPIN_EMOJI} | ${SPIN_EMOJI} ]** 🎰\n${header}`
        );

        await sleep(650);
        const suspense = slot1 === slot2;
        await msg.edit(
          `🎰 **[ ${slot1} | ${slot2} | ${SPIN_EMOJI} ]** 🎰\n${
            suspense
              ? L(user, '⚡ **ဆက်တူနေပြီ! နောက်ဆုံးတစ်လုံး...**', '⚡ **MATCHING PAIR! Final reel...**')
              : header
          }`
        );

        await sleep(suspense ? 1050 : 650);

        if (payout > 0) {
          const freshUser = await getUser(message.author.id, message.author.username);
          freshUser.balance += payout;
          await freshUser.save();
        }

        const board = `🎰 **[ ${slot1} | ${slot2} | ${slot3} ]** 🎰`;
        const feverLine = L(
          user,
          `🔥 Fever: ${formatFeverBar(state.fever)} • 📊 ${state.recent.join(' ') || '—'}`,
          `🔥 Fever: ${formatFeverBar(state.fever)} • 📊 ${state.recent.join(' ') || '—'}`
        );
        const wildTag = outcome.reels.includes(WILD) ? ' *(🌟 WILD)*' : '';

        if (outcome.kind === 'triple') {
          const label = L(user, outcome.sym.mm, outcome.sym.en);
          return msg.edit(
            L(
              user,
              `${board}\n🎉 **${label} (${outcome.mult}x)**${wildTag} — **+${payout.toLocaleString()} coins** အနိုင်ရရှိပါတယ်!\n${feverLine}${feverNote}`,
              `${board}\n🎉 **${label} (${outcome.mult}x)**${wildTag} — You won **+${payout.toLocaleString()} coins**!\n${feverLine}${feverNote}`
            )
          );
        }

        if (outcome.kind === 'highPair') {
          return msg.edit(
            L(
              user,
              `${board}\n✨ **High Pair (1.2x)**${wildTag} — **+${payout.toLocaleString()} coins** ရရှိပါတယ်!\n${feverLine}${feverNote}`,
              `${board}\n✨ **High Pair (1.2x)**${wildTag} — You got **+${payout.toLocaleString()} coins**!\n${feverLine}${feverNote}`
            )
          );
        }

        if (outcome.kind === 'lowPair') {
          return msg.edit(
            L(
              user,
              `${board}\n🛡️ **Fruit Pair (0.75x Cashback)**${wildTag} — **+${payout.toLocaleString()} coins** ပြန်ရပါတယ်!\n${feverLine}${feverNote}`,
              `${board}\n🛡️ **Fruit Pair (0.75x Cashback)**${wildTag} — Returned **+${payout.toLocaleString()} coins**!\n${feverLine}${feverNote}`
            )
          );
        }

        return msg.edit(
          L(
            user,
            `${board}\n💸 ဘာမှ မတူလို့ **-${bet.toLocaleString()} coins** ရှုံးသွားပါတယ်။\n${feverLine}${feverNote}`,
            `${board}\n💸 No matches! You lost **-${bet.toLocaleString()} coins**.\n${feverLine}${feverNote}`
          )
        );
      } finally {
        activeGambling.delete(message.author.id);
      }
    },
  },
];