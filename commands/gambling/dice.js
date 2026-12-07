const { randomInt } = require('node:crypto');

const { User } = require('../../models/User');

const {
  activeGambling,
  sleep,
  validateBet,
} = require('../../utils/gamblingState');

const { L } = require('../../utils/i18n');

// ==========================================
// DICE SETTINGS
// ==========================================

const ROLL_DELAY = 1200;

const DICE_EMOJIS = [
  '1️⃣',
  '2️⃣',
  '3️⃣',
  '4️⃣',
  '5️⃣',
  '6️⃣',
];

// ==========================================
// PARSE CHOICE
// ==========================================

function parseChoice(raw) {
  const choice = String(raw || '')
    .trim()
    .toLowerCase();

  if (
    ['s', 'small', 'အသေး']
      .includes(choice)
  ) {
    return 'small';
  }

  if (
    ['b', 'big', 'အကြီး']
      .includes(choice)
  ) {
    return 'big';
  }

  if (
    ['t', 'triple', 'lan', 'လန့်']
      .includes(choice)
  ) {
    return 'triple';
  }

  return null;
}

// ==========================================
// SECURE DICE ROLL
// ==========================================

function rollDice() {
  const d1 = randomInt(1, 7);
  const d2 = randomInt(1, 7);
  const d3 = randomInt(1, 7);

  const sum = d1 + d2 + d3;

  const isTriple =
    d1 === d2 &&
    d2 === d3;

  let result;

  if (isTriple) {
    result = 'triple';

  } else if (
    sum >= 4 &&
    sum <= 10
  ) {
    result = 'small';

  } else {
    result = 'big';
  }

  return {
    d1,
    d2,
    d3,
    sum,
    isTriple,
    result,
  };
}

// ==========================================
// ORIGINAL PAYOUT SYSTEM
// ==========================================

function calculateProfit(
  bet,
  choice,
  result
) {
  if (choice !== result) {
    return -bet;
  }

  return choice === 'triple'
    ? bet * 32
    : bet;
}

// ==========================================
// ATOMIC BALANCE SETTLEMENT
// ==========================================

async function settleDice(
  userId,
  bet,
  profit
) {
  if (
    !Number.isSafeInteger(bet) ||
    !Number.isSafeInteger(profit) ||
    bet <= 0 ||
    profit < -bet
  ) {
    throw new Error(
      'Invalid Dice settlement'
    );
  }

  const result = await User.updateOne(
    {
      userId,

      isBanned: {
        $ne: true,
      },

      balance: {
        $gte: bet,

        $lte:
          Number.MAX_SAFE_INTEGER -
          Math.max(profit, 0),
      },
    },

    {
      $inc: {
        balance: profit,
      },
    }
  );

  return result.matchedCount === 1;
}

// ==========================================
// SAFE MESSAGE UPDATE
// ==========================================

async function publishResult(
  message,
  gameMsg,
  content
) {
  if (gameMsg) {
    try {
      await gameMsg.edit({
        content,
        components: [],
      });

      return;

    } catch (err) {
      console.error(
        '[Dice] Message Edit:',
        err
      );
    }
  }

  try {
    await message.reply({
      content,
    });

  } catch (err) {
    console.error(
      '[Dice] Fallback Reply:',
      err
    );
  }
}

// ==========================================
// RESULT LABEL
// ==========================================

function getResultLabel(
  outcome,
  user
) {
  const {
    d1,
    d2,
    d3,
    sum,
    result,
  } = outcome;

  if (result === 'triple') {
    return L(
      user,

      `🔥 လန့် (${d1}-${d2}-${d3})`,

      `🔥 Triple (${d1}-${d2}-${d3})`
    );
  }

  if (result === 'small') {
    return L(
      user,

      `🔽 အသေး (ပေါင်းလဒ်: ${sum})`,

      `🔽 Small (Sum: ${sum})`
    );
  }

  return L(
    user,

    `🔼 အကြီး (ပေါင်းလဒ်: ${sum})`,

    `🔼 Big (Sum: ${sum})`
  );
}

// ==========================================
// DICE COMMAND
// ==========================================

module.exports = [
  {
    names: ['d', 'dice'],

    async execute(
      message,
      args,
      user
    ) {
      const uid =
        message.author.id;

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

            '🎲 သင်သည် လောင်းကစားပွဲတစ်ခု ကစားနေဆဲ ဖြစ်ပါတယ်! အရင်ပွဲ ပြီးအောင် စောင့်ပါ။',

            '🎲 You already have an active gambling game! Finish it first.'
          )
        );
      }

      // ====================================
      // VALIDATE BET
      // ====================================

      const { bet, error } =
        validateBet(
          args[0],

          user.balance,

          L(
            user,

            'ဥပမာ - `Kd 1000 s` / `Kd all b` / `Kd 500 t`',

            'e.g. `Kd 1000 s` / `Kd all b` / `Kd 500 t`'
          ),

          user
        );

      if (error) {
        return message.reply(error);
      }

      // ====================================
      // VALIDATE CHOICE
      // ====================================

      const choice =
        parseChoice(args[1]);

      if (!choice) {
        return message.reply(
          L(
            user,

            '❌ ရွေးချယ်မှု ထည့်ပေးပါ!\n\n' +
            '`s` = 🔽 အသေး\n' +
            '`b` = 🔼 အကြီး\n' +
            '`t` = 🔥 လန့် (32x)\n\n' +
            'ဥပမာ - `Kd 1000 s` သို့မဟုတ် `Kd all b`',

            '❌ Choose an option!\n\n' +
            '`s` = 🔽 Small\n' +
            '`b` = 🔼 Big\n' +
            '`t` = 🔥 Triple (32x)\n\n' +
            'Example: `Kd 1000 s` or `Kd all b`'
          )
        );
      }

      // ====================================
      // ACQUIRE GAME LOCK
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

      let gameMsg = null;

      let settlementAttempted = false;

      try {

        // ==================================
        // FRESH BALANCE CHECK
        // ==================================

        const freshUser =
          await User.findOne({
            userId: uid,
          })
            .select('balance isBanned')
            .lean();

        if (
          !freshUser ||
          freshUser.isBanned ||
          !Number.isSafeInteger(
            freshUser.balance
          ) ||
          freshUser.balance < bet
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
        // CHOICE LABELS
        // ==================================

        const choiceMap = {
          small: L(
            user,

            '🔽 အသေး (4-10)',

            '🔽 Small (4-10)'
          ),

          big: L(
            user,

            '🔼 အကြီး (11-17)',

            '🔼 Big (11-17)'
          ),

          triple: L(
            user,

            '🔥 လန့် (3 လုံးတူ • 32x)',

            '🔥 Triple (All 3 same • 32x)'
          ),
        };

        // ==================================
        // ROLLING MESSAGE
        // ==================================

        gameMsg = await message.reply(
          L(
            user,

            `🎲 **${choiceMap[choice]}** ကို **${bet.toLocaleString()} coins** လောင်းပြီး အံစာခေါက်လိုက်ပါပြီ...\n` +
            '**[ 🔄 | 🔄 | 🔄 ]** *အံစာတုံး လှိမ့်နေပါသည်...*',

            `🎲 Bet **${bet.toLocaleString()} coins** on **${choiceMap[choice]}** and rolled the dice...\n` +
            '**[ 🔄 | 🔄 | 🔄 ]** *Rolling dice...*'
          )
        );

        await sleep(ROLL_DELAY);

        // ==================================
        // GENERATE RESULT
        // ==================================

        const outcome =
          rollDice();

        const profit =
          calculateProfit(
            bet,
            choice,
            outcome.result
          );

        const won = profit > 0;

        const resultLabel =
          getResultLabel(
            outcome,
            user
          );

        const {
          d1,
          d2,
          d3,
          isTriple,
        } = outcome;

        const board =
          `🎲 **[ ${DICE_EMOJIS[d1 - 1]} | ` +
          `${DICE_EMOJIS[d2 - 1]} | ` +
          `${DICE_EMOJIS[d3 - 1]} ]** ` +
          `➔ **${resultLabel}**`;

        // ==================================
        // SETTLE BALANCE ONLY ONCE
        // ==================================

        settlementAttempted = true;

        const settled =
          await settleDice(
            uid,
            bet,
            profit
          );

        if (!settled) {
          await publishResult(
            message,
            gameMsg,

            L(
              user,

              '❌ လက်ကျန်ငွေ မလုံလောက်ခြင်း သို့မဟုတ် ကစားခွင့်မရှိခြင်းကြောင့် ပွဲပျက်ပြယ်ပါသည်။',

              '❌ Round cancelled. Insufficient balance or player unavailable.'
            )
          );

          return;
        }

        // ==================================
        // WIN RESULT
        // ==================================

        if (won) {

          const tripleNote =
            choice === 'triple'
              ? ' (**32x JACKPOT!**)'
              : '';

          await publishResult(
            message,
            gameMsg,

            L(
              user,

              `${board}\n` +
              `🎉 **အနိုင်ရရှိပါတယ်!**${tripleNote} ` +
              `**+${profit.toLocaleString()} coins** ရရှိပါတယ်။`,

              `${board}\n` +
              `🎉 **You won!**${tripleNote} ` +
              `**+${profit.toLocaleString()} coins**.`
            )
          );

          return;
        }

        // ==================================
        // LOSE RESULT
        // ==================================

        const tripleLossNote =
          isTriple &&
          choice !== 'triple'

            ? L(
                user,

                ' *(လန့် ကျသွားသဖြင့် အသေး/အကြီး ရှုံးပါသည်)*',

                ' *(Triple rolled—Small/Big bets lose)*'
              )

            : '';

        await publishResult(
          message,
          gameMsg,

          L(
            user,

            `${board}\n` +
            `💸 **ရှုံးသွားပါတယ်!**${tripleLossNote} ` +
            `**-${bet.toLocaleString()} coins** ဆုံးရှုံးသွားပါတယ်။`,

            `${board}\n` +
            `💸 **You lost!**${tripleLossNote} ` +
            `**-${bet.toLocaleString()} coins**.`
          )
        );

      } catch (err) {

        console.error(
          '[Dice] Command Error:',
          err
        );

        // ==================================
        // ERROR BEFORE SETTLEMENT
        // ==================================

        if (!settlementAttempted) {

          await publishResult(
            message,
            gameMsg,

            L(
              user,

              '⚠️ ပွဲမစတင်နိုင်ပါ။ Coins ဖြတ်ယူထားခြင်း မရှိပါ။',

              '⚠️ Round could not start. No coins deducted.'
            )
          );

          return;
        }

        // ==================================
        // UNKNOWN DATABASE RESULT
        // ==================================

        await publishResult(
          message,
          gameMsg,

          L(
            user,

            '⚠️ ပွဲရလဒ်နှင့် ငွေပေးချေမှုကို အတည်မပြုနိုင်ပါ။ နောက်ထပ်မကစားမီ `kbal` ဖြင့် လက်ကျန်ငွေ စစ်ဆေးပါ။',

            '⚠️ Settlement not confirmed. Check your balance with `kbal` before playing again.'
          )
        );

      } finally {

        // ==================================
        // RELEASE ONLY OWN LOCK
        // ==================================

        activeGambling.release(
          uid,
          token
        );
      }
    },
  },
];