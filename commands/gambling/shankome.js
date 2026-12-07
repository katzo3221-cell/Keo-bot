
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');

const { getUser } = require('../../models/User');

const {
  activeGambling,
  validateBet,
  extractBetAndOpponent,
  createShuffledDeck,
  formatHand,
} = require('../../utils/gamblingState');

const { L } = require('../../utils/i18n');

const EPHEMERAL_FLAG = MessageFlags?.Ephemeral ?? 64;

const SKM_RANK_ORDER = {
  A: 1,
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  '10': 10,
  J: 11,
  Q: 12,
  K: 13,
};

// ==================== HAND EVALUATION ====================

function evaluateSkm(hand, langTarget = 'mm') {
  const sum = hand.reduce((acc, c) => {
    if (c.rank === 'A') return acc + 1;
    if (['10', 'J', 'Q', 'K'].includes(c.rank)) {
      return acc;
    }
    return acc + parseInt(c.rank, 10);
  }, 0);

  const points = sum % 10;

  const isDo =
    hand.length === 2 &&
    (points === 8 || points === 9);

  const allSameSuit = hand.every(
    c => c.suit === hand[0].suit
  );

  const allSameRank = hand.every(
    c => c.rank === hand[0].rank
  );

  let mult = 1;
  let tag = '';

  if (hand.length === 3 && allSameRank) {
    mult = 3;
    tag = L(langTarget, 'သုံးချပ်ပူး', '3 of a Kind');
  } else if (hand.length === 3 && allSameSuit) {
    mult = 3;
    tag = L(langTarget, 'ပွင့်တူ ၃ ချပ်', '3-Card Flush');
  } else if (hand.length === 2 && allSameRank) {
    mult = 2;
    tag = L(langTarget, 'ပူး ၂ ချပ်', 'Pair');
  } else if (hand.length === 2 && allSameSuit) {
    mult = 2;
    tag = L(langTarget, 'ပွင့်တူ ၂ ချပ်', '2-Card Flush');
  }

  const highestCard = Math.max(
    ...hand.map(c => SKM_RANK_ORDER[c.rank] || 0)
  );

  const baseLabel = isDo
    ? L(langTarget, `🔥 ${points} ဒို`, `🔥 ${points} Do`)
    : L(langTarget, `${points} မှတ်`, `${points} pts`);

  return {
    points,
    isDo,
    mult,
    tag,
    highestCard,
    label: `${baseLabel}${tag ? ` • ${tag}` : ''}`,
  };
}

function compareSkmHands(h1, h2) {
  const e1 = evaluateSkm(h1);
  const e2 = evaluateSkm(h2);

  if (e1.isDo !== e2.isDo) {
    return e1.isDo ? 1 : -1;
  }

  if (e1.points !== e2.points) {
    return e1.points > e2.points ? 1 : -1;
  }

  if (e1.mult !== e2.mult) {
    return e1.mult > e2.mult ? 1 : -1;
  }

  if (e1.highestCard !== e2.highestCard) {
    return e1.highestCard > e2.highestCard ? 1 : -1;
  }

  return 0;
}

// ==================== SAFE HELPERS ====================

function logError(context, err) {
  console.error(`[SKM] ${context}:`, err);
}

async function ack(i) {
  if (!i || i.deferred || i.replied) return;

  try {
    await i.deferUpdate();
  } catch (err) {
    logError('Interaction acknowledgement', err);
  }
}

async function privateReply(i, content) {
  try {
    await i.reply({
      content,
      flags: EPHEMERAL_FLAG,
    });
  } catch (err) {
    logError('Private interaction reply', err);
  }
}

async function editGame(msg, payload) {
  try {
    await msg.edit(payload);
  } catch (err) {
    logError('Message edit', err);
  }
}

async function publishResult(
  message,
  gameMsg,
  embed,
  interaction = null
) {
  const payload = {
    embeds: [embed],
    components: [],
  };

  if (gameMsg) {
    try {
      await gameMsg.edit(payload);
      return;
    } catch (err) {
      logError('Result message edit', err);
    }

    if (
      interaction &&
      (interaction.deferred || interaction.replied)
    ) {
      try {
        await interaction.editReply(payload);
        return;
      } catch (err) {
        logError('Result interaction edit', err);
      }
    }
  }

  try {
    await message.reply(payload);
  } catch (err) {
    logError('Result fallback reply', err);
  }
}

function errorEmbed(user) {
  return new EmbedBuilder()
    .setColor('#E74C3C')
    .setDescription(
      L(
        user,
        '❌ ပွဲရလဒ် သိမ်းဆည်းရာတွင် အမှားဖြစ်ခဲ့ပါသည်။ Coins အခြေအနေကို Admin နှင့် စစ်ဆေးပါ။',
        '❌ An error occurred while settling the game. Ask an admin to verify your balance.'
      )
    );
}

async function refundPlayer(id, name, bet) {
  const account = await getUser(id, name);
  account.balance += bet;
  await account.save();
}

// ==================== SOLO SKM ====================

async function playSolo(message, user, bet) {
  const id = message.author.id;
  const name = message.author.username;

  let resolved = false;
  let debited = false;
  let gameMsg = null;
  let collector = null;

  const release = () => activeGambling.delete(id);

  try {
    const deck = createShuffledDeck();

    const freshStartUser = await getUser(id, name);

    if (freshStartUser.balance < bet) {
      release();

      return message.reply(
        L(
          user,
          '❌ Coins မလုံလောက်တော့ပါ။',
          '❌ You no longer have enough coins.'
        )
      );
    }

    freshStartUser.balance -= bet;
    await freshStartUser.save();

    debited = true;

    const playerHand = [deck.pop(), deck.pop()];
    const dealerHand = [deck.pop(), deck.pop()];

    // ==================== SOLO RESULT ====================

    const resolveSoloSkm = async (
      interaction = null,
      draw = false
    ) => {
      // Prevent duplicate settlement.
      if (resolved) return;

      // IMPORTANT: Lock result before stopping collector.
      resolved = true;

      if (collector && !collector.ended) {
        collector.stop('done');
      }

      try {
        // Prevent Discord interaction timeout.
        await ack(interaction);

        if (draw) {
          playerHand.push(deck.pop());
        }

        const pEval = evaluateSkm(playerHand, user);

        const dEvalInitial = evaluateSkm(
          dealerHand,
          user
        );

        if (
          !pEval.isDo &&
          !dEvalInitial.isDo &&
          dEvalInitial.points <= 4
        ) {
          dealerHand.push(deck.pop());
        }

        const dEval = evaluateSkm(dealerHand, user);

        let playerWon = false;
        let tieReasonNote = '';

        if (pEval.isDo !== dEval.isDo) {
          playerWon = pEval.isDo;
        } else if (pEval.points !== dEval.points) {
          playerWon = pEval.points > dEval.points;
        } else if (pEval.mult !== dEval.mult) {
          playerWon = pEval.mult > dEval.mult;

          tieReasonNote = playerWon
            ? L(
                user,
                ' *(အမှတ်တူ အဆပိုကြီး၍ အနိုင်ရပါသည်)*',
                ' *(Won tie with higher multiplier)*'
              )
            : L(
                user,
                ' *(အမှတ်တူ ဒိုင်အဆပိုကြီး၍ ရှုံးပါသည်)*',
                " *(Lost tie to dealer's higher multiplier)*"
              );
        } else {
          tieReasonNote = L(
            user,
            ' *(အမှတ်နှင့် အဆတူ ဒိုင်စားပါသည်)*',
            ' *(Dealer wins exact ties)*'
          );
        }

        let desc;
        let color = '#E74C3C';

        if (playerWon) {
          const soloMult =
            pEval.mult === 3
              ? 2
              : pEval.mult === 2
              ? 1.5
              : 1;

          const winProfit = Math.floor(bet * soloMult);

          const freshUser = await getUser(id, name);

          freshUser.balance += bet + winProfit;

          await freshUser.save();

          color = '#2ECC71';

          const multText =
            soloMult > 1
              ? L(
                  user,
                  ` (**${soloMult}x အဆ!**)`,
                  ` (**${soloMult}x Bonus!**)`
                )
              : '';

          desc = L(
            user,
            `🎉 **အနိုင်ရရှိပါတယ်!**${multText}${tieReasonNote} **+${winProfit.toLocaleString()} coins** ရရှိပါတယ်!`,
            `🎉 **You Won!**${multText}${tieReasonNote} **+${winProfit.toLocaleString()} coins**!`
          );
        } else {
          desc = L(
            user,
            `💸 **ရှုံးသွားပါတယ်!**${tieReasonNote} ဒိုင်က **${dEval.label}** ဖြင့် အနိုင်ရသွားပါတယ်။ (**-${bet.toLocaleString()} coins**)`,
            `💸 **You Lost!**${tieReasonNote} Dealer won with **${dEval.label}**. (**-${bet.toLocaleString()} coins**)`
          );
        }

        const finalEmbed = new EmbedBuilder()
          .setColor(color)
          .setTitle(
            L(
              user,
              `🎴 ${name} ၏ ရှမ်းကိုးမီး ရလဒ်`,
              `🎴 ${name}'s Shan Koe Mee Result`
            )
          )
          .addFields(
            {
              name: L(
                user,
                `🧑 သင့်ဖဲ (${pEval.label})`,
                `🧑 Your Hand (${pEval.label})`
              ),
              value: formatHand(playerHand),
              inline: true,
            },
            {
              name: L(
                user,
                `🤖 ဒိုင်ဖဲ (${dEval.label})`,
                `🤖 Dealer (${dEval.label})`
              ),
              value: formatHand(dealerHand),
              inline: true,
            }
          )
          .setDescription(desc);

        await publishResult(
          message,
          gameMsg,
          finalEmbed,
          interaction
        );
      } catch (err) {
        logError('Solo settlement', err);

        await publishResult(
          message,
          gameMsg,
          errorEmbed(user),
          interaction
        );
      } finally {
        release();
      }
    };

    // Natural Do: resolve immediately.
    if (
      evaluateSkm(playerHand).isDo ||
      evaluateSkm(dealerHand).isDo
    ) {
      return await resolveSoloSkm();
    }

    const pNow = evaluateSkm(playerHand, user);

    const startEmbed = new EmbedBuilder()
      .setColor('#E67E22')
      .setTitle(
        L(
          user,
          `🎴 ${name} ၏ ရှမ်းကိုးမီး (လောင်းကြေး: ${bet.toLocaleString()} coins)`,
          `🎴 ${name}'s Shan Koe Mee (Bet: ${bet.toLocaleString()} coins)`
        )
      )
      .addFields(
        {
          name: L(
            user,
            `🧑 သင့်ဖဲ (${pNow.label})`,
            `🧑 Your Hand (${pNow.label})`
          ),
          value: formatHand(playerHand),
          inline: true,
        },
        {
          name: L(
            user,
            '🤖 ဒိုင်ဖဲ (?)',
            '🤖 Dealer (?)'
          ),
          value: '`[ ❓ ]` `[ ❓ ]`',
          inline: true,
        }
      )
      .setDescription(
        L(
          user,
          '၃ ချပ်မြောက် **ဆွဲမည်** သို့မဟုတ် **ရပ်မည်** ရွေးချယ်ပါ *(၃၀ စက္ကန့်အတွင်း)*',
          'Choose **Draw** for a 3rd card or **Stay** *(30 seconds)*'
        )
      );

    const row = new ActionRowBuilder()
      .addComponents(
        new ButtonBuilder()
          .setCustomId('skm_draw')
          .setLabel(
            L(user, '🃏 ဆွဲမည် (Draw)', '🃏 Draw')
          )
          .setStyle(ButtonStyle.Success),

        new ButtonBuilder()
          .setCustomId('skm_stay')
          .setLabel(
            L(user, '🛑 ရပ်မည် (Stay)', '🛑 Stay')
          )
          .setStyle(ButtonStyle.Danger)
      );

    gameMsg = await message.reply({
      embeds: [startEmbed],
      components: [row],
    });

    collector = gameMsg.createMessageComponentCollector({
      time: 30000,
    });

    // ==================== SOLO BUTTONS ====================

    collector.on('collect', async i => {
      if (i.user.id !== id) {
        return privateReply(
          i,
          L(
            user,
            '❌ ဒါက သင့်ရဲ့ ရှမ်းကိုးမီးပွဲ မဟုတ်ပါဘူး!',
            '❌ This is not your Shan Koe Mee game!'
          )
        );
      }

      if (
        resolved ||
        !['skm_draw', 'skm_stay'].includes(i.customId)
      ) {
        return ack(i);
      }

      // FIX: Do not stop collector before resolving.
      await resolveSoloSkm(
        i,
        i.customId === 'skm_draw'
      );
    });

    // ==================== SOLO TIMEOUT ====================

    collector.on('end', async (_, reason) => {
      if (resolved || reason === 'done') return;

      if (reason === 'time') {
        return resolveSoloSkm();
      }

      resolved = true;

      try {
        await refundPlayer(id, name, bet);

        if (reason !== 'messageDelete') {
          const cancelEmbed = new EmbedBuilder()
            .setColor('#95A5A6')
            .setDescription(
              L(
                user,
                'ပွဲပယ်ဖျက်ပြီး Coins ပြန်အမ်းပြီးပါပြီ။',
                'Game cancelled. Bet refunded.'
              )
            );

          await editGame(gameMsg, {
            embeds: [cancelEmbed],
            components: [],
          });
        }
      } catch (err) {
        logError('Solo cancellation refund', err);
      } finally {
        release();
      }
    });
  } catch (err) {
    logError('Solo setup', err);

    if (!resolved) {
      resolved = true;

      if (collector && !collector.ended) {
        collector.stop('cancelled');
      }

      if (debited) {
        try {
          await refundPlayer(id, name, bet);
        } catch (refundErr) {
          logError('Solo setup refund', refundErr);
        }
      }

      await publishResult(
        message,
        gameMsg,
        errorEmbed(user)
      );
    }

    release();
  }
}

// ==================== PVP SKM ====================

async function playPvp(message, user, bet, opponent) {
  const id = message.author.id;
  const oppId = opponent.id;

  const name = message.author.username;
  const oppName = opponent.username;

  let opponentLocked = false;
  let inviteHandled = false;
  let resolved = false;

  let challengeMsg = null;
  let inviteCollector = null;
  let gameCollector = null;

  const debited = [];

  const release = () => {
    activeGambling.delete(id);

    if (opponentLocked) {
      activeGambling.delete(oppId);
    }
  };

  const refundDebits = async () => {
    for (const p of debited) {
      try {
        await refundPlayer(p.id, p.name, bet);
      } catch (err) {
        logError(`PvP refund ${p.id}`, err);
      }
    }
  };

  try {
    const oppUser = await getUser(oppId, oppName);

    if (oppUser.balance < bet) {
      release();

      return message.reply(
        L(
          user,
          `❌ **${oppName}** တွင် လောင်းကြေး **${bet.toLocaleString()} coins** မလုံလောက်ပါ!`,
          `❌ **${oppName}** does not have **${bet.toLocaleString()} coins** to match this bet!`
        )
      );
    }

    // ==================== PVP INVITATION ====================

    const inviteEmbed = new EmbedBuilder()
      .setColor('#E67E22')
      .setTitle(
        L(
          user,
          `🎴 PvP ရှမ်းကိုးမီး စိန်ခေါ်မှု — ${bet.toLocaleString()} coins`,
          `🎴 PvP Shan Koe Mee Challenge — ${bet.toLocaleString()} coins`
        )
      )
      .setDescription(
        L(
          user,
          `**${name}** က **${oppName}** ကို လောင်းကြေး **${bet.toLocaleString()} coins** ဖြင့် ရှမ်းကိုးမီး စိန်ခေါ်လိုက်ပါပြီ!\n` +
          `🏆 အနိုင်ရသူသည် စုစုပေါင်း **${(bet * 2).toLocaleString()} coins** ရရှိပါမည်။\n` +
          `<@${oppId}> အနေဖြင့် **၃၀ စက္ကန့်အတွင်း** ရွေးချယ်ပါ —`,

          `**${name}** challenged **${oppName}** to Shan Koe Mee for **${bet.toLocaleString()} coins**!\n` +
          `🏆 Winner takes the pot of **${(bet * 2).toLocaleString()} coins**.\n` +
          `<@${oppId}>, accept or decline within 30 seconds.`
        )
      );

    const inviteRow = new ActionRowBuilder()
      .addComponents(
        new ButtonBuilder()
          .setCustomId('skmpvp_accept')
          .setLabel(
            L(
              user,
              '🎴 Accept (လက်ခံမည်)',
              '🎴 Accept'
            )
          )
          .setStyle(ButtonStyle.Success),

        new ButtonBuilder()
          .setCustomId('skmpvp_reject')
          .setLabel(
            L(
              user,
              '❌ Reject (ငြင်းပယ်မည်)',
              '❌ Reject'
            )
          )
          .setStyle(ButtonStyle.Danger)
      );

    challengeMsg = await message.reply({
      content: `<@${oppId}>`,
      embeds: [inviteEmbed],
      components: [inviteRow],
    });

    inviteCollector =
      challengeMsg.createMessageComponentCollector({
        time: 30000,
      });

    inviteCollector.on('collect', async i => {
      if (inviteHandled) {
        return ack(i);
      }

      // ==================== REJECT ====================

      if (i.customId === 'skmpvp_reject') {
        if (
          i.user.id !== id &&
          i.user.id !== oppId
        ) {
          return privateReply(
            i,
            L(
              user,
              '❌ ဒီစိန်ခေါ်မှုက သင့်အတွက် မဟုတ်ပါဘူး!',
              '❌ This challenge is not for you!'
            )
          );
        }

        inviteHandled = true;
        inviteCollector.stop('rejected');

        try {
          await ack(i);

          const rejectText =
            i.user.id === id
              ? L(
                  user,
                  `❌ **${name}** က ရှမ်းကိုးမီး PvP စိန်ခေါ်မှုကို ပြန်လည်ပယ်ဖျက်လိုက်ပါပြီ။`,
                  `❌ **${name}** cancelled the PvP challenge.`
                )
              : L(
                  user,
                  `❌ **${oppName}** က ရှမ်းကိုးမီး PvP စိန်ခေါ်မှုကို ငြင်းပယ်လိုက်ပါပြီ။`,
                  `❌ **${oppName}** declined the PvP challenge.`
                );

          const rejectEmbed = new EmbedBuilder()
            .setColor('#E74C3C')
            .setDescription(rejectText);

          await editGame(challengeMsg, {
            content: '',
            embeds: [rejectEmbed],
            components: [],
          });
        } finally {
          release();
        }

        return;
      }

      // ==================== ACCEPT ====================

      if (i.customId !== 'skmpvp_accept') {
        return ack(i);
      }

      if (i.user.id !== oppId) {
        return privateReply(
          i,
          L(
            user,
            '❌ ဒီစိန်ခေါ်မှုက သင့်ကို ခေါ်ထားတာ မဟုတ်ပါဘူး!',
            '❌ This challenge was not sent to you!'
          )
        );
      }

      if (activeGambling.has(oppId)) {
        return privateReply(
          i,
          L(
            user,
            '❌ သင် အခြားလောင်းကစားပွဲ ကစားနေဆဲ ဖြစ်ပါတယ်!',
            '❌ You are already in another gambling game!'
          )
        );
      }

      inviteHandled = true;

      activeGambling.add(oppId);

      opponentLocked = true;

      inviteCollector.stop('accepted');

      try {
        await ack(i);

        const [freshP1, freshP2] = await Promise.all([
          getUser(id, name),
          getUser(oppId, oppName),
        ]);

        if (
          freshP1.balance < bet ||
          freshP2.balance < bet
        ) {
          const errEmbed = new EmbedBuilder()
            .setColor('#E74C3C')
            .setDescription(
              L(
                user,
                '❌ ကစားသမားတစ်ဦးတွင် လောင်းကြေး မလုံလောက်တော့သဖြင့် ပွဲပျက်ပြယ်သွားပါပြီ။',
                '❌ Match cancelled because one player no longer has enough coins.'
              )
            );

          await editGame(challengeMsg, {
            content: '',
            embeds: [errEmbed],
            components: [],
          });

          release();
          return;
        }

        freshP1.balance -= bet;
        await freshP1.save();

        debited.push({
          id,
          name,
        });

        freshP2.balance -= bet;
        await freshP2.save();

        debited.push({
          id: oppId,
          name: oppName,
        });

        const deck = createShuffledDeck();

        const p1 = {
          id,
          name,
          hand: [deck.pop(), deck.pop()],
          done: false,
        };

        const p2 = {
          id: oppId,
          name: oppName,
          hand: [deck.pop(), deck.pop()],
          done: false,
        };

        const players = {
          [id]: p1,
          [oppId]: p2,
        };

        if (evaluateSkm(p1.hand).isDo) {
          p1.done = true;
        }

        if (evaluateSkm(p2.hand).isDo) {
          p2.done = true;
        }

        const cardWord = n =>
          L(user, `${n} ချပ်`, `${n} cards`);

        const statusLabel = p =>
          p.done
            ? L(
                user,
                `✅ **အဆင်သင့်ဖြစ်ပြီ** (${cardWord(p.hand.length)})`,
                `✅ **Ready** (${cardWord(p.hand.length)})`
              )
            : L(
                user,
                `⏳ **စဉ်းစားနေဆဲ** (${cardWord(p.hand.length)})`,
                `⏳ **Deciding...** (${cardWord(p.hand.length)})`
              );

        const buildPvpEmbed = () =>
          new EmbedBuilder()
            .setColor('#F39C12')
            .setTitle(
              L(
                user,
                `🎴 PvP ရှမ်းကိုးမီး: ${name} VS ${oppName} (Pot: ${(bet * 2).toLocaleString()} coins)`,
                `🎴 PvP Shan Koe Mee: ${name} VS ${oppName} (Pot: ${(bet * 2).toLocaleString()} coins)`
              )
            )
            .setDescription(
              L(
                user,
                '`👁️ ကိုယ့်ဖဲကြည့်မည်` ကိုနှိပ်ပြီး **ဆွဲမည် (၁ ချပ်)** သို့မဟုတ် **ရပ်မည်** ရွေးချယ်ပါ *(၄၅ စက္ကန့်အတွင်း)*',
                'Click `👁️ View Hand` then choose **Draw** or **Stay** *(45 seconds)*'
              )
            )
            .addFields(
              {
                name: `🧑 ${name}`,
                value: statusLabel(p1),
                inline: true,
              },
              {
                name: `🧑 ${oppName}`,
                value: statusLabel(p2),
                inline: true,
              }
            );

        const gameRow = new ActionRowBuilder()
          .addComponents(
            new ButtonBuilder()
              .setCustomId('skmpvp_view')
              .setLabel(
                L(
                  user,
                  '👁️ ကိုယ့်ဖဲကြည့်မည်',
                  '👁️ View Hand'
                )
              )
              .setStyle(ButtonStyle.Primary),

            new ButtonBuilder()
              .setCustomId('skmpvp_draw')
              .setLabel(
                L(
                  user,
                  '🃏 ဆွဲမည် (Draw)',
                  '🃏 Draw'
                )
              )
              .setStyle(ButtonStyle.Success),

            new ButtonBuilder()
              .setCustomId('skmpvp_stay')
              .setLabel(
                L(
                  user,
                  '🛑 ရပ်မည် (Stay)',
                  '🛑 Stay'
                )
              )
              .setStyle(ButtonStyle.Danger)
          );

        // Prevent old embeds overwriting final results.
        let statusQueue = Promise.resolve();

        const updateStatus = () => {
          statusQueue = statusQueue.then(async () => {
            if (!resolved) {
              await editGame(challengeMsg, {
                content: '',
                embeds: [buildPvpEmbed()],
                components: [gameRow],
              });
            }
          });

          return statusQueue;
        };

        // ==================== PVP RESULT ====================

        const resolvePvpSkm = async (btn = null) => {
          if (resolved) return;

          resolved = true;

          if (
            gameCollector &&
            !gameCollector.ended
          ) {
            gameCollector.stop('finished');
          }

          try {
            const e1 = evaluateSkm(p1.hand, user);
            const e2 = evaluateSkm(p2.hand, user);

            const cmp = compareSkmHands(
              p1.hand,
              p2.hand
            );

            let desc;
            let color = '#95A5A6';

            if (cmp !== 0) {
              const winner = cmp > 0 ? p1 : p2;

              const winUser = await getUser(
                winner.id,
                winner.name
              );

              winUser.balance += bet * 2;

              await winUser.save();

              color = '#2ECC71';

              desc = L(
                user,
                `🏆 **${winner.name}** က အနိုင်ရရှိပြီး **+${bet.toLocaleString()} coins** *(စုစုပေါင်း ${(bet * 2).toLocaleString()} coins)* ရရှိသွားပါပြီ!`,
                `🏆 **${winner.name}** won **+${bet.toLocaleString()} coins** *(Total pot: ${(bet * 2).toLocaleString()} coins)*!`
              );
            } else {
              await refundPlayer(id, name, bet);
              await refundPlayer(oppId, oppName, bet);

              desc = L(
                user,
                `🛡️ **သရေကျပါတယ်!** နှစ်ဖက်လုံး လောင်းကြေး **${bet.toLocaleString()} coins** စီ ပြန်လည်ရရှိပါတယ်။`,
                `🛡️ **Draw!** Refunded **${bet.toLocaleString()} coins** to both players.`
              );
            }

            const finalEmbed = new EmbedBuilder()
              .setColor(color)
              .setTitle(
                L(
                  user,
                  `🎴 PvP ရှမ်းကိုးမီး ရလဒ် — ${name} VS ${oppName}`,
                  `🎴 PvP Shan Koe Mee Result — ${name} VS ${oppName}`
                )
              )
              .addFields(
                {
                  name: `🧑 ${name} (${e1.label})`,
                  value: formatHand(p1.hand),
                  inline: true,
                },
                {
                  name: `🧑 ${oppName} (${e2.label})`,
                  value: formatHand(p2.hand),
                  inline: true,
                }
              )
              .setDescription(desc);

            await statusQueue;

            await publishResult(
              message,
              challengeMsg,
              finalEmbed,
              btn || i
            );
          } catch (err) {
            logError('PvP settlement', err);

            await statusQueue.catch(() => {});

            await publishResult(
              message,
              challengeMsg,
              errorEmbed(user),
              i
            );
          } finally {
            release();
          }
        };

        if (p1.done && p2.done) {
          return await resolvePvpSkm();
        }

        await challengeMsg.edit({
          content: '',
          embeds: [buildPvpEmbed()],
          components: [gameRow],
        });

        gameCollector =
          challengeMsg.createMessageComponentCollector({
            time: 45000,
          });

        // ==================== PVP BUTTONS ====================

        gameCollector.on('collect', async btn => {
          if (resolved) {
            return ack(btn);
          }

          const actor = players[btn.user.id];

          if (!actor) {
            return privateReply(
              btn,
              L(
                user,
                '❌ သင်က ဒီပွဲထဲက ကစားသမား မဟုတ်ပါဘူး!',
                '❌ You are not a player in this match!'
              )
            );
          }

          const evalNow = evaluateSkm(
            actor.hand,
            user
          );

          // View Hand
          if (btn.customId === 'skmpvp_view') {
            const note = evalNow.isDo
              ? L(
                  user,
                  '\n🔥 *(ဒိုကျနေသဖြင့် အလိုအလျောက် ရပ်ပြီးသားဖြစ်ပါသည်)*',
                  '\n🔥 *(Natural Do — automatically standing)*'
                )
              : '';

            return privateReply(
              btn,
              L(
                user,
                `🎴 **သင့်လက်ရှိဖဲ (${evalNow.label}):** ${formatHand(actor.hand)}${note}`,
                `🎴 **Your Hand (${evalNow.label}):** ${formatHand(actor.hand)}${note}`
              )
            );
          }

          if (
            !['skmpvp_draw', 'skmpvp_stay']
              .includes(btn.customId)
          ) {
            return ack(btn);
          }

          // Prevent duplicate draw/stay.
          if (actor.done) {
            return privateReply(
              btn,
              L(
                user,
                '✅ သင် ရွေးချယ်ပြီးသား ဖြစ်ပါတယ်! တခြားတစ်ယောက်ကို စောင့်ပေးပါ။',
                '✅ You already locked in! Waiting for your opponent.'
              )
            );
          }

          if (btn.customId === 'skmpvp_draw') {
            actor.hand.push(deck.pop());
          }

          // Set done before awaiting interaction reply.
          actor.done = true;

          const newEval = evaluateSkm(
            actor.hand,
            user
          );

          const response =
            btn.customId === 'skmpvp_draw'
              ? L(
                  user,
                  `🃏 ၃ ချပ်မြောက် ဆွဲပြီး — **(${newEval.label}):** ${formatHand(actor.hand)}`,
                  `🃏 Drew 3rd card — **(${newEval.label}):** ${formatHand(actor.hand)}`
                )
              : L(
                  user,
                  `🛑 **${newEval.label}** ဖြင့် ရပ်လိုက်ပါပြီ။ ဖဲ: ${formatHand(actor.hand)}`,
                  `🛑 Staying with **${newEval.label}**. Hand: ${formatHand(actor.hand)}`
                );

          const reply = privateReply(btn, response);

          if (p1.done && p2.done) {
            const settlement = resolvePvpSkm();

            await Promise.all([
              reply,
              settlement,
            ]);
          } else {
            await reply;

            if (!resolved) {
              await updateStatus();
            }
          }
        });

        // ==================== PVP TIMEOUT ====================

        gameCollector.on('end', async (_, reason) => {
          if (resolved) return;

          if (
            reason === 'messageDelete' ||
            reason === 'channelDelete' ||
            reason === 'guildDelete'
          ) {
            resolved = true;

            try {
              await refundDebits();
            } finally {
              release();
            }

            return;
          }

          // Automatic stay when the timer expires.
          await resolvePvpSkm();
        });
      } catch (err) {
        logError('PvP setup', err);

        if (!resolved) {
          resolved = true;

          if (
            gameCollector &&
            !gameCollector.ended
          ) {
            gameCollector.stop('cancelled');
          }

          await refundDebits();

          await publishResult(
            message,
            challengeMsg,
            errorEmbed(user),
            i
          );

          release();
        }
      }
    });

    // ==================== INVITE TIMEOUT ====================

    inviteCollector.on('end', async (_, reason) => {
      if (inviteHandled) return;

      inviteHandled = true;

      try {
        if (reason === 'time') {
          const timeoutEmbed = new EmbedBuilder()
            .setColor('#95A5A6')
            .setDescription(
              L(
                user,
                `⏳ **${oppName}** မှ ၃၀ စက္ကန့်အတွင်း ပြန်မဖြေသဖြင့် ရှမ်းကိုးမီး PvP စိန်ခေါ်မှု ပျက်ပြယ်သွားပါပြီ။`,
                `⏳ **${oppName}** did not respond within 30 seconds. PvP challenge expired.`
              )
            );

          await editGame(challengeMsg, {
            content: '',
            embeds: [timeoutEmbed],
            components: [],
          });
        }
      } finally {
        release();
      }
    });
  } catch (err) {
    logError('PvP invite', err);

    release();

    await publishResult(
      message,
      challengeMsg,
      errorEmbed(user)
    );
  }
}

// ==================== COMMAND EXPORT ====================

module.exports = [
  {
    names: ['skm', 'shan'],

    async execute(message, args, user) {
      const id = message.author.id;

      if (activeGambling.has(id)) {
        return message.reply(
          L(
            user,
            '🃏 သင်သည် လောင်းကစားပွဲတစ်ခု ကစားနေဆဲ ဖြစ်ပါတယ်! အရင်ပွဲ ပြီးအောင် ဆော့ပါ။',
            '🃏 You already have an active gambling game! Finish it first.'
          )
        );
      }

      const { opponent, betArg } =
        extractBetAndOpponent(message, args);

      const { bet, error } = validateBet(
        betArg,
        user.balance,
        'Solo: `Kskm 1000` | PvP: `Kskm @User 1000`',
        user
      );

      if (error) {
        return message.reply(error);
      }

      if (opponent) {
        if (opponent.bot) {
          return message.reply(
            L(
              user,
              '❌ Bot များကို PvP စိန်ခေါ်၍ မရပါ။',
              '❌ You cannot challenge bots to PvP.'
            )
          );
        }

        if (opponent.id === id) {
          return message.reply(
            L(
              user,
              '❌ ကိုယ့်ကိုယ်ကိုယ် ပြန်စိန်ခေါ်၍ မရပါ။',
              '❌ You cannot challenge yourself.'
            )
          );
        }

        if (activeGambling.has(opponent.id)) {
          return message.reply(
            L(
              user,
              `❌ **${opponent.username}** သည် လက်ရှိ အခြားလောင်းကစားပွဲ ကစားနေဆဲ ဖြစ်ပါတယ်။`,
              `❌ **${opponent.username}** is currently in another gambling game.`
            )
          );
        }
      }

      // Reserve player before asynchronous operations.
      activeGambling.add(id);

      if (opponent) {
        return playPvp(
          message,
          user,
          bet,
          opponent
        );
      }

      return playSolo(
        message,
        user,
        bet
      );
    },
  },
];
