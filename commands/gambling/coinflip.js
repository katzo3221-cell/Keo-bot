const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');
const { getUser } = require('../../models/User');
const { activeGambling, sleep, validateBet } = require('../../utils/gamblingState');
const { L } = require('../../utils/i18n');

const EPHEMERAL_FLAG = MessageFlags?.Ephemeral ?? 64;
const MAX_BET = 250000;

const channelPatterns = new Map();
const cfUserStates = new Map();
const MAX_CACHE = 2000;

function getChannelPattern(channelId) {
  if (!channelPatterns.has(channelId)) {
    if (channelPatterns.size >= MAX_CACHE) {
      channelPatterns.delete(channelPatterns.keys().next().value);
    }
    channelPatterns.set(channelId, []);
  }
  return channelPatterns.get(channelId);
}

function getCfState(userId) {
  if (!cfUserStates.has(userId)) {
    if (cfUserStates.size >= MAX_CACHE) {
      cfUserStates.delete(cfUserStates.keys().next().value);
    }
    cfUserStates.set(userId, { winStreak: 0, lossStreak: 0, lossBetSum: 0 });
  }
  return cfUserStates.get(userId);
}

function parseSide(raw) {
  if (!raw) return null;
  const q = String(raw).toLowerCase().trim();
  if (['h', 'head', 'heads', 'ခေါင်း'].includes(q)) return 'heads';
  if (['t', 'tail', 'tails', 'ပန်း'].includes(q)) return 'tails';
  return null;
}

function formatChoiceLabel(choice, user) {
  return choice === 'heads'
    ? L(user, 'ခေါင်း (Heads)', 'Heads')
    : L(user, 'ပန်း (Tails)', 'Tails');
}

function formatResultLabel(result, user) {
  if (result === 'heads') return L(user, '👑 ခေါင်း (Heads)', '👑 Heads');
  if (result === 'tails') return L(user, '🌸 ပန်း (Tails)', '🌸 Tails');
  return L(user, '🪙✨ ထောင်လျက် (EDGE 3x!)', '🪙✨ EDGE (3x!)');
}

function formatPatternBar(history) {
  if (!history.length) return '—';
  const icons = history
    .map((item) => (item === 'heads' ? '👑' : item === 'tails' ? '🌸' : '🪙'))
    .join(' ');
  const hCount = history.filter((item) => item === 'heads').length;
  const tCount = history.filter((item) => item === 'tails').length;
  return `${icons} *(👑 ${hCount} • 🌸 ${tCount})*`;
}

function buildButtons(bet, lastWon, lastChoice, user, disabled = false) {
  const doubleBet = bet * 2;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`cf_heads_${bet}`)
      .setLabel(L(user, `👑 ခေါင်း (${bet.toLocaleString()})`, `👑 Heads (${bet.toLocaleString()})`))
      .setStyle(lastChoice === 'heads' ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId(`cf_tails_${bet}`)
      .setLabel(L(user, `🌸 ပန်း (${bet.toLocaleString()})`, `🌸 Tails (${bet.toLocaleString()})`))
      .setStyle(lastChoice === 'tails' ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId(`cf_${lastChoice}_${doubleBet}`)
      .setLabel(
        lastWon
          ? L(user, `🔥 2x ဆက်ထိုး (${doubleBet.toLocaleString()})`, `🔥 Double (${doubleBet.toLocaleString()})`)
          : L(user, `⚡ 2x (${doubleBet.toLocaleString()})`, `⚡ 2x (${doubleBet.toLocaleString()})`)
      )
      .setStyle(lastWon ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setDisabled(disabled || doubleBet > MAX_BET)
  );
  return [row];
}

function rollOutcome(choice, bet, state) {
  if (state.lossStreak > 0) {
    const avgLossBet = state.lossBetSum / state.lossStreak;
    if (bet > Math.max(100, avgLossBet * 2.5)) {
      state.lossStreak = 0;
      state.lossBetSum = 0;
    }
  }

  if (Math.random() < 0.015) {
    return { result: 'edge', won: true, mult: 3 };
  }

  let winChance = 0.475;
  if (state.lossStreak >= 5) winChance = 0.72;
  else if (state.lossStreak === 4) winChance = 0.62;
  else if (state.lossStreak === 3) winChance = 0.54;

  const won = Math.random() < winChance;
  const result = won ? choice : choice === 'heads' ? 'tails' : 'heads';
  return { result, won, mult: won ? 2 : 0 };
}

async function playRound(targetMsg, isReply, message, bet, choice, user) {
  const userId = message.author.id;
  const username = message.author.username;
  const state = getCfState(userId);
  const pattern = getChannelPattern(message.channel.id);
  const choiceText = formatChoiceLabel(choice, user);

  const flipContent = L(
    user,
    `🪙 **${choiceText}** ကို **${bet.toLocaleString()} coins** လောင်းပြီး အကြွေစေ့ မြှောက်လိုက်ပါပြီ...\n🔄 *အကြွေစေ့ လည်နေပါသည်...*`,
    `🪙 Bet **${bet.toLocaleString()} coins** on **${choiceText}** and flipped the coin...\n🔄 *Flipping...*`
  );

  const msg = isReply
    ? await message.reply({
        content: flipContent,
        components: buildButtons(bet, false, choice, user, true),
      })
    : await targetMsg.edit({
        content: flipContent,
        components: buildButtons(bet, false, choice, user, true),
      });

  await sleep(1100);

  const outcome = rollOutcome(choice, bet, state);
  const totalReturn = Math.floor(bet * outcome.mult);
  const netProfit = totalReturn - bet;

  pattern.push(outcome.result);
  if (pattern.length > 12) pattern.shift();

  if (outcome.won) {
    state.winStreak += 1;
    state.lossStreak = 0;
    state.lossBetSum = 0;

    const freshUser = await getUser(userId, username);
    freshUser.balance += totalReturn;
    await freshUser.save();
  } else {
    state.winStreak = 0;
    state.lossStreak += 1;
    state.lossBetSum += bet;
  }

  const resultText = formatResultLabel(outcome.result, user);
  const patternLine = L(
    user,
    `📊 Pattern (၁၂ ပွဲ): ${formatPatternBar(pattern)}`,
    `📊 Pattern (Last 12): ${formatPatternBar(pattern)}`
  );

  let finalText;
  if (outcome.result === 'edge') {
    finalText = L(
      user,
      `🪙 အကြွေစေ့ ကျသွားပါပြီ — **${resultText}**!\n✨ **RARE EDGE (3x)!** **+${netProfit.toLocaleString()} coins** အမြတ်ရရှိပါတယ်!\n${patternLine}`,
      `🪙 The coin landed on **${resultText}**!\n✨ **RARE EDGE (3x)!** You profited **+${netProfit.toLocaleString()} coins**!\n${patternLine}`
    );
  } else if (outcome.won) {
    const streakText =
      state.winStreak >= 2
        ? L(user, ` • 🔥 **${state.winStreak} ပွဲဆက်နိုင်!**`, ` • 🔥 **${state.winStreak} Win Streak!**`)
        : '';
    finalText = L(
      user,
      `🪙 အကြွေစေ့ ကျသွားပါပြီ — **${resultText}**!\n🎉 **နိုင်ပါတယ်! (2x)**${streakText} **+${netProfit.toLocaleString()} coins** ရရှိပါတယ်။\n${patternLine}`,
      `🪙 The coin landed on **${resultText}**!\n🎉 **You won! (2x)**${streakText} **+${netProfit.toLocaleString()} coins**.\n${patternLine}`
    );
  } else {
    finalText = L(
      user,
      `🪙 အကြွေစေ့ ကျသွားပါပြီ — **${resultText}**!\n😢 **ရှုံးသွားပါတယ်!** **-${bet.toLocaleString()} coins** ဆုံးရှုံးသွားပါတယ်။\n${patternLine}`,
      `🪙 The coin landed on **${resultText}**!\n😢 **You lost!** **-${bet.toLocaleString()} coins**.\n${patternLine}`
    );
  }

  await msg.edit({
    content: finalText,
    components: buildButtons(bet, outcome.won, choice, user, false),
  }).catch(() => {});

  return { msg, lastWon: outcome.won, lastChoice: choice };
}

module.exports = [
  // Coinflip ကစားခြင်း (Kcf / Kcoinflip) — Pattern Bar + Soft Pity + Rare 3x Edge + Replay Buttons
  {
    names: ['cf', 'coinflip'],
    async execute(message, args, user) {
      const userId = message.author.id;
      if (activeGambling.has(userId)) {
        return message.reply(
          L(
            user,
            '🎲 သင်သည် လောင်းကစားပွဲတစ်ခု ကစားနေဆဲ ဖြစ်ပါတယ်! အရင်ပွဲ ပြီးအောင် စောင့်ပါ။',
            '🎲 You already have an active gambling game! Finish it first.'
          )
        );
      }

      let betArg = args[0];
      let sideArg = args[1];
      if (parseSide(args[0]) && args[1]) {
        sideArg = args[0];
        betArg = args[1];
      }

      const { bet, error } = validateBet(
        betArg,
        user.balance,
        L(user, 'ဥပမာ - `Kcf 100` သို့မဟုတ် `Kcf all`', 'e.g. `Kcf 100` or `Kcf all`'),
        user
      );
      if (error) return message.reply(error);

      const choice = parseSide(sideArg) || 'heads';

      activeGambling.add(userId);
      let gameMsg = null;
      let currentBet = bet;
      let lastWon = false;
      let lastChoice = choice;

      try {
        const currentUser = await getUser(userId, message.author.username);
        if (currentUser.balance < bet) {
          return message.reply(L(user, '❌ လက်ကျန်ငွေ မလုံလောက်ပါ!', '❌ Insufficient balance!'));
        }

        currentUser.balance -= bet;
        await currentUser.save();

        const res = await playRound(null, true, message, bet, choice, user);
        gameMsg = res.msg;
        lastWon = res.lastWon;
        lastChoice = res.lastChoice;
      } finally {
        activeGambling.delete(userId);
      }

      if (!gameMsg) return;

      const collector = gameMsg.createMessageComponentCollector({ idle: 45000 });
      let flipping = false;

      collector.on('collect', async (i) => {
        try {
          if (i.user.id !== userId) {
            return i.reply({
              content: L(user, '❌ ဒါက သင့်ရဲ့ Coinflip ပွဲမဟုတ်ပါဘူး!', '❌ This is not your Coinflip game!'),
              flags: EPHEMERAL_FLAG,
            });
          }

          if (flipping || activeGambling.has(userId)) {
            return i.reply({
              content: L(user, '⏳ အကြွေစေ့ လည်နေတုန်း ခဏစောင့်ပါ!', '⏳ Wait for the coin flip to finish!'),
              flags: EPHEMERAL_FLAG,
            });
          }

          const [, nextChoice, rawBet] = i.customId.split('_');
          const nextBet = parseInt(rawBet, 10);
          if (!['heads', 'tails'].includes(nextChoice) || isNaN(nextBet) || nextBet < 1 || nextBet > MAX_BET) {
            return i.reply({
              content: L(user, '❌ လောင်းကြေး မမှန်ကန်ပါ!', '❌ Invalid bet amount!'),
              flags: EPHEMERAL_FLAG,
            });
          }

          const freshUser = await getUser(userId, message.author.username);
          if (freshUser.balance < nextBet) {
            return i.reply({
              content: L(user, '❌ လက်ကျန်ငွေ မလုံလောက်တော့ပါ!', '❌ Insufficient balance!'),
              flags: EPHEMERAL_FLAG,
            });
          }

          flipping = true;
          activeGambling.add(userId);
          currentBet = nextBet;
          freshUser.balance -= nextBet;
          await freshUser.save();

          await i.deferUpdate().catch(() => {});

          try {
            const res = await playRound(gameMsg, false, message, nextBet, nextChoice, user);
            lastWon = res.lastWon;
            lastChoice = res.lastChoice;
          } finally {
            flipping = false;
            activeGambling.delete(userId);
          }
        } catch (err) {
          flipping = false;
          activeGambling.delete(userId);
          console.error('Coinflip button error:', err);
        }
      });

      collector.on('end', async () => {
        if (!flipping) {
          await gameMsg.edit({
            components: buildButtons(currentBet, lastWon, lastChoice, user, true),
          }).catch(() => {});
        }
      });
    },
  },
];