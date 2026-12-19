const { bridge: legacyDrain } = require('../../utils/legacyDrain');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');

const { User } =
  require('../../models/User');

const {
  activeGambling,
  processingUsers,
  sleep,
  validateBet,
  getMaxBet,
} = require('../../utils/gamblingState');

const { L } =
  require('../../utils/i18n');

const winStreaks = new Map();
const MAX_CACHE = 2000;

// ==========================================
// WIN STREAK
// ==========================================

function getWinStreak(userId) {
  if (!winStreaks.has(userId)) {

    if (winStreaks.size >= MAX_CACHE) {
      winStreaks.delete(
        winStreaks.keys().next().value
      );
    }

    winStreaks.set(userId, 0);
  }

  return winStreaks.get(userId);
}

// ==========================================
// SIDE
// ==========================================

function parseSide(raw) {
  if (!raw) return null;

  const q = String(raw)
    .toLowerCase()
    .trim();

  if (
    ['h', 'head', 'heads', 'ခေါင်း']
      .includes(q)
  ) {
    return 'heads';
  }

  if (
    ['t', 'tail', 'tails', 'ပန်း']
      .includes(q)
  ) {
    return 'tails';
  }

  return null;
}

function formatChoiceLabel(choice, user) {
  return choice === 'heads'
    ? L(user, 'ခေါင်း (Heads)', 'Heads')
    : L(user, 'ပန်း (Tails)', 'Tails');
}

function formatResultLabel(result, user) {
  if (result === 'heads') {
    return L(
      user,
      '👑 ခေါင်း (Heads)',
      '👑 Heads'
    );
  }

  if (result === 'tails') {
    return L(
      user,
      '🌸 ပန်း (Tails)',
      '🌸 Tails'
    );
  }

  return L(
    user,
    '🪙✨ ထောင်လျက် (EDGE 3x!)',
    '🪙✨ EDGE (3x!)'
  );
}

// ==========================================
// BUTTONS
// ==========================================

function buildButtons(
  bet,
  lastWon,
  lastChoice,
  user,
  disabled = false
) {
  const safeBet =
    Math.max(1, Number(bet) || 1);

  const doubleBet = safeBet * 2;

  const side =
    lastChoice === 'tails'
      ? 'tails'
      : 'heads';

  const row =
    new ActionRowBuilder()
      .addComponents(

        new ButtonBuilder()
          .setCustomId(
            `cf_heads_${safeBet}`
          )
          .setLabel(
            L(
              user,
              `👑 ခေါင်း (${safeBet.toLocaleString()})`,
              `👑 Heads (${safeBet.toLocaleString()})`
            )
          )
          .setStyle(
            side === 'heads'
              ? ButtonStyle.Primary
              : ButtonStyle.Secondary
          )
          .setDisabled(disabled),

        new ButtonBuilder()
          .setCustomId(
            `cf_tails_${safeBet}`
          )
          .setLabel(
            L(
              user,
              `🌸 ပန်း (${safeBet.toLocaleString()})`,
              `🌸 Tails (${safeBet.toLocaleString()})`
            )
          )
          .setStyle(
            side === 'tails'
              ? ButtonStyle.Primary
              : ButtonStyle.Secondary
          )
          .setDisabled(disabled),

        new ButtonBuilder()
          .setCustomId(
            `cf_${side}_${doubleBet}`
          )
          .setLabel(
            lastWon
              ? L(
                  user,
                  `🔥 2x ဆက်ထိုး (${doubleBet.toLocaleString()})`,
                  `🔥 Double (${doubleBet.toLocaleString()})`
                )
              : `⚡ 2x (${doubleBet.toLocaleString()})`
          )
          .setStyle(
            lastWon
              ? ButtonStyle.Success
              : ButtonStyle.Secondary
          )
          .setDisabled(
            disabled ||
            doubleBet > getMaxBet(user)
          )
      );

  return [row];
}

// ==========================================
// ORIGINAL GAME PROBABILITY
// ==========================================

function rollOutcome(choice) {
  const roll = Math.random();

  if (roll < 0.015) {
    return {
      result: 'edge',
      won: true,
      mult: 3,
    };
  }

  const won =
    Math.random() < 0.5;

  const result = won
    ? choice
    : choice === 'heads'
      ? 'tails'
      : 'heads';

  return {
    result,
    won,
    mult: won ? 2 : 0,
  };
}

// ==========================================
// PRIVATE RESPONSE
// ==========================================

async function replyEphemeral(
  interaction,
  content
) {
  const payload =
    MessageFlags?.Ephemeral
      ? {
          content,
          flags: MessageFlags.Ephemeral,
        }
      : {
          content,
          ephemeral: true,
        };

  return interaction.reply(payload)
    .catch(() => {});
}

// ==========================================
// PLAY ROUND
// ==========================================

async function playRound(
  targetMsg,
  isReply,
  message,
  bet,
  choice,
  user
) {
  const userId =
    message.author.id;

  const choiceText =
    formatChoiceLabel(choice, user);

  const flipContent = L(
    user,

    `🪙 **${choiceText}** ကို **${bet.toLocaleString()} coins** လောင်းပြီး အကြွေစေ့ မြှောက်လိုက်ပါပြီ...\n🔄 *အကြွေစေ့ လည်နေပါသည်...*`,

    `🪙 Bet **${bet.toLocaleString()} coins** on **${choiceText}**.\n🔄 *Flipping...*`
  );

  const payload = {
    content: flipContent,

    components: buildButtons(
      bet,
      false,
      choice,
      user,
      true
    ),
  };

  const msg = isReply
    ? await message.reply(payload)
    : await targetMsg.edit(payload);

  await sleep(1000);

  const outcome =
    rollOutcome(choice);

  const totalReturn =
    Math.floor(bet * outcome.mult);

  const netProfit =
    totalReturn - bet;

  // ========================================
  // ATOMIC BALANCE SETTLEMENT
  // ========================================

  const settled = await User.updateOne(
    {
      userId,

      isBanned: {
        $ne: true,
      },

      balance: {
        $gte: bet,

        $lte:
          Number.MAX_SAFE_INTEGER -
          Math.max(netProfit, 0),
      },
    },
    {
      $inc: {
        balance: netProfit,
      },
    }
  );

  if (settled.matchedCount !== 1) {

    await msg.edit({
      content: L(
        user,
        '❌ လက်ကျန်ငွေ မလုံလောက်ပါ သို့မဟုတ် ပွဲစတင်၍ မရပါ။',
        '❌ Insufficient balance or game unavailable.'
      ),

      components: [],
    }).catch(() => {});

    return {
      msg,
      insufficient: true,
    };
  }

  // ========================================
  // UPDATE STREAK
  // ========================================

  const currentStreak = outcome.won
    ? getWinStreak(userId) + 1
    : 0;

  winStreaks.set(
    userId,
    currentStreak
  );

  const resultText =
    formatResultLabel(
      outcome.result,
      user
    );

  let finalText;

  if (outcome.result === 'edge') {

    finalText = L(
      user,

      `🪙 အကြွေစေ့ ကျသွားပါပြီ — **${resultText}**!\n✨ **RARE EDGE (3x)!** **+${netProfit.toLocaleString()} coins** အမြတ်ရရှိပါတယ်!`,

      `🪙 The coin landed on **${resultText}**!\n✨ **RARE EDGE (3x)!** You profited **+${netProfit.toLocaleString()} coins**!`
    );

  } else if (outcome.won) {

    const streakText =
      currentStreak >= 2
        ? L(
            user,
            ` • 🔥 **${currentStreak} ပွဲဆက်နိုင်!**`,
            ` • 🔥 **${currentStreak} Win Streak!**`
          )
        : '';

    finalText = L(
      user,

      `🪙 အကြွေစေ့ ကျသွားပါပြီ — **${resultText}**!\n🎉 **နိုင်ပါတယ်! (2x)**${streakText} **+${netProfit.toLocaleString()} coins** ရရှိပါတယ်။`,

      `🪙 The coin landed on **${resultText}**!\n🎉 **You won! (2x)**${streakText} **+${netProfit.toLocaleString()} coins**.`
    );

  } else {

    finalText = L(
      user,

      `🪙 အကြွေစေ့ ကျသွားပါပြီ — **${resultText}**!\n😢 **ရှုံးသွားပါတယ်!** **-${bet.toLocaleString()} coins** ဆုံးရှုံးသွားပါတယ်။`,

      `🪙 The coin landed on **${resultText}**!\n😢 **You lost!** **-${bet.toLocaleString()} coins**.`
    );
  }

  await msg.edit({
    content: finalText,

    components: buildButtons(
      bet,
      outcome.won,
      choice,
      user,
      false
    ),
  }).catch(console.error);

  return {
    msg,
    lastWon: outcome.won,
    lastChoice: choice,
  };
}

// ==========================================
// COMMAND
// ==========================================

module.exports = [
  {
    names: ['cf', 'coinflip'],

    async execute(message, args, user) {

      const userId =
        message.author.id;

      if (activeGambling.has(userId)) {
        return message.reply(
          L(
            user,
            '🎲 သင်သည် လောင်းကစားပွဲတစ်ခု ကစားနေဆဲ ဖြစ်ပါတယ်!',
            '🎲 You already have an active gambling game!'
          )
        );
      }

      const safeArgs =
        Array.isArray(args) ? args : [];

      let betArg = safeArgs[0];
      let sideArg = safeArgs[1];

      if (
        parseSide(safeArgs[0]) &&
        safeArgs[1]
      ) {
        sideArg = safeArgs[0];
        betArg = safeArgs[1];
      }

      const { bet, error } =
        validateBet(
          betArg,
          user.balance,

          L(
            user,
            'ဥပမာ - `Kcf 100` သို့မဟုတ် `Kcf all`',
            'e.g. `Kcf 100` or `Kcf all`'
          ),

          user
        );

      if (error) {
        return message.reply(error);
      }

      const choice =
        parseSide(sideArg) || 'heads';

      // ====================================
      // ACQUIRE GAME LOCK
      // ====================================

      const token =
        activeGambling.acquire(userId);

      if (!token) {
        return message.reply(
          L(
            user,
            '⏳ အခြားပွဲရှိနေပါသည်။',
            '⏳ Another game is active.'
          )
        );
      }

      let gameMsg = null;
      let currentBet = bet;
      let lastWon = false;
      let lastChoice = choice;

      try {

        const res = await playRound(
          null,
          true,
          message,
          bet,
          choice,
          user
        );

        if (res.insufficient) return;

        gameMsg = res.msg;
        lastWon = res.lastWon;
        lastChoice = res.lastChoice;

      } catch (err) {

        console.error(
          'Coinflip Initial Error:',
          err
        );

        return message.reply(
          L(
            user,
            '⚠️ ပွဲရလဒ် အတည်မပြုနိုင်ပါ။ လက်ကျန်ငွေ စစ်ပါ။',
            '⚠️ Round not confirmed. Check your balance.'
          )
        ).catch(() => {});

      } finally {

        activeGambling.release(
          userId,
          token
        );
      }

      if (
        !gameMsg ||
        typeof gameMsg
          .createMessageComponentCollector
          !== 'function'
      ) {
        return;
      }

      const collector =
        legacyDrain.createCollector(gameMsg, {
          idle: 45000,
        }, { newWork: true });

      let flipping = false;

      // ====================================
      // REPLAY INTERACTION
      // ====================================

      legacyDrain.on(collector, 'collect',
        async i => {

          if (i.user.id !== userId) {
            return replyEphemeral(
              i,
              L(
                user,
                '❌ ဒါက သင့်ပွဲမဟုတ်ပါ။',
                '❌ This is not your game.'
              )
            );
          }

          if (
            flipping ||
            processingUsers.has(userId) ||
            activeGambling.has(userId)
          ) {
            return replyEphemeral(
              i,
              L(
                user,
                '⏳ ခဏစောင့်ပါ။',
                '⏳ Please wait.'
              )
            );
          }

          const match =
            /^cf_(heads|tails)_(\d+)$/
              .exec(i.customId);

          const nextBet = match
            ? Number(match[2])
            : NaN;

          if (
            !Number.isSafeInteger(nextBet) ||
            nextBet < 1 ||
            nextBet > getMaxBet(user)
          ) {
            return replyEphemeral(
              i,
              L(
                user,
                '❌ လောင်းကြေး မမှန်ကန်ပါ။',
                '❌ Invalid bet.'
              )
            );
          }

          // Lock ကို Database နှင့်
          // Interaction မလုပ်မီ ရယူခြင်း

          const roundToken =
            activeGambling.acquire(userId);

          if (!roundToken) {
            return replyEphemeral(
              i,
              L(
                user,
                '⏳ အခြားပွဲရှိနေပါသည်။',
                '⏳ Another game is active.'
              )
            );
          }

          flipping = true;

          try {

            await i.deferUpdate();

            if (collector.ended) return;

            const freshUser = await User.findOne({ userId }).lean();
            if (!freshUser || freshUser.isBanned || validateBet(String(nextBet), freshUser.balance, 'Kcf <amount>', freshUser).error) {
              collector.stop('ineligible');
              await gameMsg.edit({ content: L(user, '❌ လောင်းကြေး သို့မဟုတ် လက်ကျန်ငွေ မမှန်ပါ။', '❌ Bet limit or balance no longer allows this round.'), components: [] });
              return;
            }
            currentBet = nextBet;

            const res =
              await playRound(
                gameMsg,
                false,
                message,
                nextBet,
                match[1],
                freshUser
              );

            if (res.insufficient) {
              collector.stop(
                'insufficient'
              );

              return;
            }

            lastWon = res.lastWon;
            lastChoice = res.lastChoice;

          } catch (err) {

            console.error(
              'Coinflip Replay Error:',
              err
            );

            collector.stop('error');

            await gameMsg.edit({
              content: L(
                user,
                '⚠️ ပွဲရလဒ် အတည်မပြုနိုင်ပါ။ လက်ကျန်ငွေ စစ်ပါ။',
                '⚠️ Round not confirmed. Check your balance.'
              ),

              components: [],
            }).catch(() => {});

          } finally {

            flipping = false;

            activeGambling.release(
              userId,
              roundToken
            );

            if (collector.ended) {
              await gameMsg.edit({
                components: [],
              }).catch(() => {});
            }
          }
        }
      );

      // ====================================
      // COLLECTOR END
      // ====================================

      legacyDrain.on(collector, 'end',
        async () => {

          if (!flipping) {

            await gameMsg.edit({
              components: buildButtons(
                currentBet,
                lastWon,
                lastChoice,
                user,
                true
              ),
            }).catch(() => {});
          }
        }
      );
    },
  },
];