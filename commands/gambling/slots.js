const { randomInt } = require('node:crypto');

const { User } = require('../../models/User');

const {
  activeGambling,
  sleep,
  validateBet,
} = require('../../utils/gamblingState');

const { L } = require('../../utils/i18n');

// ==========================================
// SLOT SETTINGS
// ==========================================

const SPIN_EMOJI = '🔄';
const WILD = '🌟';

const SYMBOLS = [
  {
    key: 'seven',
    emoji: '7️⃣',
    mult: 20,
    mm: 'ဂျက်ပေါ့ (7️⃣)',
    en: 'JACKPOT (7️⃣)',
  },
  {
    key: 'diamond',
    emoji: '💎',
    mult: 10,
    mm: 'စိန်တုံး (💎)',
    en: 'DIAMOND (💎)',
  },
  {
    key: 'bell',
    emoji: '🔔',
    mult: 6,
    mm: 'ခေါင်းလောင်း (🔔)',
    en: 'BELL (🔔)',
  },
  {
    key: 'melon',
    emoji: '🍉',
    mult: 4,
    mm: 'ဖရဲသီး (🍉)',
    en: 'MELON (🍉)',
  },
  {
    key: 'grape',
    emoji: '🍇',
    mult: 3,
    mm: 'စပျစ်သီး (🍇)',
    en: 'GRAPE (🍇)',
  },
  {
    key: 'lemon',
    emoji: '🍋',
    mult: 2,
    mm: 'သံပရာသီး (🍋)',
    en: 'LEMON (🍋)',
  },
  {
    key: 'cherry',
    emoji: '🍒',
    mult: 1.5,
    mm: 'ချယ်ရီသီး (🍒)',
    en: 'CHERRY (🍒)',
  },
];

const HIGH_SYMBOLS = SYMBOLS.slice(0, 3);
const LOW_SYMBOLS = SYMBOLS.slice(3);

// ==========================================
// SECURE RANDOM HELPERS
// ==========================================

function pickRandom(arr) {
  return arr[randomInt(arr.length)];
}

function shuffle(arr) {
  const copy = [...arr];

  for (
    let i = copy.length - 1;
    i > 0;
    i--
  ) {
    const j = randomInt(i + 1);

    [copy[i], copy[j]] =
      [copy[j], copy[i]];
  }

  return copy;
}

// ==========================================
// TRIPLE REELS
// ==========================================

function makeTripleReels(sym) {
  if (
    sym.key !== 'seven' &&
    randomInt(100) < 25
  ) {
    return shuffle([
      sym.emoji,
      sym.emoji,
      WILD,
    ]);
  }

  return [
    sym.emoji,
    sym.emoji,
    sym.emoji,
  ];
}

// ==========================================
// PAIR REELS
// ==========================================

function makePairReels(sym) {
  const other = pickRandom(
    SYMBOLS.filter(
      s => s.key !== sym.key
    )
  );

  const second =
    randomInt(100) < 20
      ? WILD
      : sym.emoji;

  return shuffle([
    sym.emoji,
    second,
    other.emoji,
  ]);
}

// ==========================================
// ORIGINAL SLOT PROBABILITY
// ==========================================

function rollSlotOutcome() {
  const table = [
    {
      type: 'triple',
      sym: SYMBOLS[0],
      weight: 4,
    },
    {
      type: 'triple',
      sym: SYMBOLS[1],
      weight: 8,
    },
    {
      type: 'triple',
      sym: SYMBOLS[2],
      weight: 15,
    },
    {
      type: 'triple',
      sym: SYMBOLS[3],
      weight: 28,
    },
    {
      type: 'triple',
      sym: SYMBOLS[4],
      weight: 45,
    },
    {
      type: 'triple',
      sym: SYMBOLS[5],
      weight: 70,
    },
    {
      type: 'triple',
      sym: SYMBOLS[6],
      weight: 90,
    },
    {
      type: 'highPair',
      weight: 80,
    },
    {
      type: 'lowPair',
      weight: 140,
    },
    {
      type: 'loss',
      weight: 520,
    },
  ];

  const total = table.reduce(
    (sum, item) => sum + item.weight,
    0
  );

  let r = randomInt(total);

  let picked = table[table.length - 1];

  for (const item of table) {
    if (r < item.weight) {
      picked = item;
      break;
    }

    r -= item.weight;
  }

  // Triple result

  if (picked.type === 'triple') {
    return {
      kind: 'triple',
      sym: picked.sym,
      mult: picked.sym.mult,
      reels: makeTripleReels(picked.sym),
    };
  }

  // Pair result

  if (
    picked.type === 'highPair' ||
    picked.type === 'lowPair'
  ) {
    const high =
      picked.type === 'highPair';

    const sym = pickRandom(
      high
        ? HIGH_SYMBOLS
        : LOW_SYMBOLS
    );

    return {
      kind: picked.type,
      sym,
      mult: high ? 1.2 : 0.75,
      reels: makePairReels(sym),
    };
  }

  // Loss result

  return {
    kind: 'loss',
    sym: null,
    mult: 0,

    reels: shuffle(SYMBOLS)
      .slice(0, 3)
      .map(s => s.emoji),
  };
}

// ==========================================
// ATOMIC BALANCE SETTLEMENT
// ==========================================

async function settleSlots(
  uid,
  bet,
  payout
) {
  if (
    !Number.isSafeInteger(bet) ||
    bet <= 0 ||

    !Number.isSafeInteger(payout) ||
    payout < 0 ||

    payout > bet * 20
  ) {
    throw new Error(
      'Invalid Slots settlement'
    );
  }

  const net = payout - bet;

  const result = await User.updateOne(
    {
      userId: uid,

      isBanned: {
        $ne: true,
      },

      balance: {
        $gte: bet,

        $lte:
          Number.MAX_SAFE_INTEGER -
          Math.max(net, 0),
      },
    },

    {
      $inc: {
        balance: net,
      },
    }
  );

  return result.matchedCount === 1;
}

// ==========================================
// SAFE MESSAGE EDIT
// ==========================================

async function safeEdit(
  msg,
  content
) {
  if (!msg) return false;

  try {
    await msg.edit(content);

    return true;

  } catch (err) {
    console.error(
      '[Slots] Edit:',
      err
    );

    return false;
  }
}

// ==========================================
// FALLBACK RESULT MESSAGE
// ==========================================

async function publishResult(
  message,
  msg,
  content
) {
  if (await safeEdit(msg, content)) {
    return;
  }

  await message.reply(content)
    .catch(err =>
      console.error(
        '[Slots] Reply:',
        err
      )
    );
}

// ==========================================
// BUILD FINAL RESULT
// ==========================================

function buildResult(
  user,
  outcome,
  bet,
  payout
) {
  const board =
    `🎰 **[ ${outcome.reels.join(' | ')} ]** 🎰`;

  const wildTag =
    outcome.reels.includes(WILD)
      ? ' *(🌟 WILD)*'
      : '';

  const net = payout - bet;

  const signed =
    `${net > 0 ? '+' : ''}${net.toLocaleString()}`;

  let label;

  // Triple win

  if (outcome.kind === 'triple') {
    label = L(
      user,
      outcome.sym.mm,
      outcome.sym.en
    );

  // High pair

  } else if (
    outcome.kind === 'highPair'
  ) {
    label = 'High Pair';

  // Fruit pair cashback

  } else if (
    outcome.kind === 'lowPair'
  ) {
    label = 'Fruit Pair (Cashback)';

  // Loss

  } else {
    return L(
      user,

      `${board}\n💸 ဘာမှ မတူလို့ **-${bet.toLocaleString()} coins** ရှုံးသွားပါတယ်။`,

      `${board}\n💸 No matches! You lost **${bet.toLocaleString()} coins**.`
    );
  }

  return L(
    user,

    `${board}\n` +
    `**${label} — ${outcome.mult}x**${wildTag}\n` +
    `💰 ပြန်ရငွေ: **${payout.toLocaleString()} coins**\n` +
    `📊 အမြတ်/အရှုံး: **${signed} coins**`,

    `${board}\n` +
    `**${label} — ${outcome.mult}x**${wildTag}\n` +
    `💰 Total return: **${payout.toLocaleString()} coins**\n` +
    `📊 Net profit/loss: **${signed} coins**`
  );
}

// ==========================================
// SLOT COMMAND
// ==========================================

module.exports = [
  {
    names: ['s', 'slots'],

    async execute(
      message,
      args,
      user
    ) {
      const uid = message.author.id;

      // ====================================
      // LOCK SYSTEM COMPATIBILITY
      // ====================================

      if (
        typeof activeGambling.acquire
          !== 'function' ||

        typeof activeGambling.release
          !== 'function'
      ) {
        return message.reply(
          '⚠️ Update utils/gamblingState.js first.'
        );
      }

      // ====================================
      // ACTIVE GAME PROTECTION
      // ====================================

      if (activeGambling.has(uid)) {
        return message.reply(
          L(
            user,

            '⏳ အခြားပွဲ ကစားနေဆဲ ဖြစ်ပါတယ်။',

            '⏳ Another game is active.'
          )
        );
      }

      // ====================================
      // BET VALIDATION
      // ====================================

      const { bet, error } =
        validateBet(
          args[0],

          user.balance,

          L(
            user,

            'ဥပမာ - `Kslots 100` သို့မဟုတ် `Kslots all`',

            'e.g. `Kslots 100` or `Kslots all`'
          ),

          user
        );

      if (error) {
        return message.reply(error);
      }

      // ====================================
      // ACQUIRE TOKEN LOCK
      // ====================================

      const token =
        activeGambling.acquire(uid);

      if (!token) {
        return message.reply(
          L(
            user,

            '⏳ အခြားပွဲ ရှိနေပါသည်။',

            '⏳ Another game is active.'
          )
        );
      }

      let msg = null;

      let attempted = false;

      let finalText = null;

      try {

        // ==================================
        // FRESH BALANCE CHECK
        // ==================================

        const fresh =
          await User.findOne({
            userId: uid,
          })
            .select('balance isBanned')
            .lean();

        if (
          !fresh ||
          fresh.isBanned ||

          !Number.isSafeInteger(
            fresh.balance
          ) ||

          fresh.balance < bet
        ) {
          return await message.reply(
            L(
              user,

              '❌ လက်ကျန်ငွေ မလုံလောက်ပါ သို့မဟုတ် ကစားခွင့်မရှိပါ။',

              '❌ Insufficient balance or game unavailable.'
            )
          );
        }

        // ==================================
        // INITIAL SPIN MESSAGE
        // ==================================

        const spinText = L(
          user,

          '*Slot စက်လှည့်နေပါသည်...*',

          '*Spinning the slots...*'
        );

        msg = await message.reply(
          `🎰 **[ ${SPIN_EMOJI} | ${SPIN_EMOJI} | ${SPIN_EMOJI} ]** 🎰\n${spinText}`
        );

        // ==================================
        // GENERATE SLOT OUTCOME
        // ==================================

        const outcome =
          rollSlotOutcome();

        const payout =
          Math.floor(
            bet * outcome.mult
          );

        const resultText =
          buildResult(
            user,
            outcome,
            bet,
            payout
          );

        // ==================================
        // SINGLE ATOMIC SETTLEMENT
        // ==================================

        attempted = true;

        const settled =
          await settleSlots(
            uid,
            bet,
            payout
          );

        if (!settled) {
          return await publishResult(
            message,
            msg,

            L(
              user,

              '❌ လက်ကျန်ငွေ သို့မဟုတ် ကစားခွင့် ပြောင်းလဲသွားသဖြင့် ပွဲပျက်ပြယ်ပါသည်။',

              '❌ Round cancelled. Balance or eligibility changed.'
            )
          );
        }

        // Settlement confirmed

        finalText = resultText;

        const [slot1, slot2] =
          outcome.reels;

        // ==================================
        // FIRST REEL ANIMATION
        // ==================================

        await sleep(650);

        const first =
          await safeEdit(
            msg,

            `🎰 **[ ${slot1} | ${SPIN_EMOJI} | ${SPIN_EMOJI} ]** 🎰\n${spinText}`
          );

        // ==================================
        // SECOND REEL ANIMATION
        // ==================================

        if (first) {

          await sleep(650);

          const second =
            await safeEdit(
              msg,

              `🎰 **[ ${slot1} | ${slot2} | ${SPIN_EMOJI} ]** 🎰\n${spinText}`
            );

          if (second) {
            await sleep(650);
          }
        }

        // ==================================
        // DISPLAY FINAL RESULT
        // ==================================

        await publishResult(
          message,
          msg,
          finalText
        );

      } catch (err) {

        console.error(
          '[Slots] Command:',
          err
        );

        // ==================================
        // SETTLEMENT ALREADY COMPLETED
        // ==================================

        if (finalText !== null) {

          await publishResult(
            message,
            msg,
            finalText
          );

        } else {

          // ================================
          // UNKNOWN DATABASE RESULT
          // ================================

          const errorText = attempted

            ? L(
                user,

                '⚠️ ငွေပေးချေမှု အတည်မပြုနိုင်ပါ။ ထပ်မကစားမီ `kbal` ဖြင့် စစ်ပါ။',

                '⚠️ Settlement not confirmed. Check `kbal` before playing again.'
              )

            : L(
                user,

                '⚠️ ပွဲမစတင်နိုင်ပါ။ Coins ဖြတ်ယူထားခြင်း မရှိပါ။',

                '⚠️ Could not start. No coins deducted.'
              );

          await publishResult(
            message,
            msg,
            errorText
          );
        }

      } finally {

        // ==================================
        // RELEASE ONLY OWN GAME LOCK
        // ==================================

        activeGambling.release(
          uid,
          token
        );
      }
    },
  },
];