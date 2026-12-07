const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');

const {
  User,
  getUser,
} = require('../../models/User');

const {
  activeGambling,
  processingUsers,
  validateBet,
  extractBetAndOpponent,
  createShuffledDeck,
  formatHand,
} = require('../../utils/gamblingState');

const { L } = require('../../utils/i18n');

const EPHEMERAL_FLAG =
  MessageFlags?.Ephemeral ?? 64;

const SOLO_TIMEOUT = 30000;
const INVITE_TIMEOUT = 30000;
const PVP_TIMEOUT = 45000;

// ======================================
// CARD RANK ORDER
// ======================================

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

// ======================================
// HAND EVALUATION
// ======================================

function evaluateSkm(
  hand,
  langTarget = 'mm'
) {
  const sum = hand.reduce((acc, c) => {
    if (c.rank === 'A') {
      return acc + 1;
    }

    if (
      ['10', 'J', 'Q', 'K']
        .includes(c.rank)
    ) {
      return acc;
    }

    return acc + Number(c.rank);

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

  if (
    hand.length === 3 &&
    allSameRank
  ) {
    mult = 3;

    tag = L(
      langTarget,
      'သုံးချပ်ပူး',
      '3 of a Kind'
    );

  } else if (
    hand.length === 3 &&
    allSameSuit
  ) {
    mult = 3;

    tag = L(
      langTarget,
      'ပွင့်တူ ၃ ချပ်',
      '3-Card Flush'
    );

  } else if (
    hand.length === 2 &&
    allSameRank
  ) {
    mult = 2;

    tag = L(
      langTarget,
      'ပူး ၂ ချပ်',
      'Pair'
    );

  } else if (
    hand.length === 2 &&
    allSameSuit
  ) {
    mult = 2;

    tag = L(
      langTarget,
      'ပွင့်တူ ၂ ချပ်',
      '2-Card Flush'
    );
  }

  const highestCard = Math.max(
    ...hand.map(
      c => SKM_RANK_ORDER[c.rank] || 0
    )
  );

  const baseLabel = isDo
    ? L(
        langTarget,
        `🔥 ${points} ဒို`,
        `🔥 ${points} Do`
      )
    : L(
        langTarget,
        `${points} မှတ်`,
        `${points} pts`
      );

  return {
    points,
    isDo,
    mult,
    tag,
    highestCard,

    label:
      `${baseLabel}${tag ? ` • ${tag}` : ''}`,
  };
}

// ======================================
// COMPARE HANDS
// ======================================

function compareSkmHands(
  h1,
  h2,
  useHighestCard = true
) {
  const e1 = evaluateSkm(h1);
  const e2 = evaluateSkm(h2);

  if (e1.isDo !== e2.isDo) {
    return e1.isDo ? 1 : -1;
  }

  if (e1.points !== e2.points) {
    return e1.points > e2.points
      ? 1
      : -1;
  }

  if (e1.mult !== e2.mult) {
    return e1.mult > e2.mult
      ? 1
      : -1;
  }

  if (
    useHighestCard &&
    e1.highestCard !== e2.highestCard
  ) {
    return e1.highestCard >
      e2.highestCard
        ? 1
        : -1;
  }

  return 0;
}

// ======================================
// SAFE HELPERS
// ======================================

function logError(context, err) {
  console.error(
    `[SKM] ${context}:`,
    err
  );
}

async function privateReply(
  interaction,
  content
) {
  try {
    if (
      interaction.deferred ||
      interaction.replied
    ) {
      await interaction.followUp({
        content,
        flags: EPHEMERAL_FLAG,
      });

    } else {
      await interaction.reply({
        content,
        flags: EPHEMERAL_FLAG,
      });
    }

  } catch (err) {
    logError(
      'Private Reply',
      err
    );
  }
}

async function safeEdit(
  msg,
  payload
) {
  try {
    await msg.edit(payload);
    return true;

  } catch (err) {
    logError(
      'Message Edit',
      err
    );

    return false;
  }
}

function resultPayload(
  text,
  color = '#95A5A6'
) {
  return {
    content: '',

    embeds: [
      new EmbedBuilder()
        .setColor(color)
        .setDescription(text),
    ],

    components: [],
  };
}

async function publishResult(
  message,
  gameMsg,
  embed
) {
  const payload = {
    content: '',
    embeds: [embed],
    components: [],
  };

  if (
    gameMsg &&
    await safeEdit(gameMsg, payload)
  ) {
    return;
  }

  await message.reply(payload)
    .catch(err =>
      logError('Result Reply', err)
    );
}

function cancelledPayload(user) {
  return resultPayload(
    L(
      user,
      '⚠️ ပွဲပျက်ပြယ်သွားပါပြီ။ Coins ဖြတ်ယူထားခြင်း မရှိပါ။',
      '⚠️ Match cancelled. No coins deducted.'
    )
  );
}

function rejectedPayload(user) {
  return resultPayload(
    L(
      user,
      '❌ လက်ကျန်ငွေ မလုံလောက်ခြင်း သို့မဟုတ် ကစားခွင့်မရှိခြင်းကြောင့် ပွဲပျက်ပြယ်ပါသည်။',
      '❌ Game cancelled. Insufficient balance or player unavailable.'
    ),

    '#E74C3C'
  );
}

function errorPayload(user) {
  return resultPayload(
    L(
      user,
      '⚠️ ငွေပေးချေမှု အတည်မပြုနိုင်ပါ။ နောက်ထပ်မကစားမီ လက်ကျန်ငွေ စစ်ဆေးပါ။',
      '⚠️ Settlement not confirmed. Check your balance before playing again.'
    ),

    '#E67E22'
  );
}

// ======================================
// CHECK FRESH BALANCE
// ======================================

async function eligible(
  uid,
  bet
) {
  const account =
    await User.findOne({
      userId: uid,
    }).lean();

  return Boolean(
    account &&
    !account.isBanned &&
    Number.isSafeInteger(
      account.balance
    ) &&
    account.balance >= bet
  );
}

// ======================================
// SOLO ATOMIC SETTLEMENT
// ======================================

async function settleSolo(
  uid,
  bet,
  net
) {
  if (
    !Number.isSafeInteger(bet) ||
    !Number.isSafeInteger(net) ||
    bet <= 0 ||
    net < -bet
  ) {
    throw new Error(
      'Invalid SKM settlement'
    );
  }

  const result =
    await User.updateOne(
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

// ======================================
// PVP TRANSACTION
// ======================================

class SettlementRejected
  extends Error {

  constructor() {
    super(
      'SKM settlement rejected'
    );
  }
}

async function settlePvp(
  winnerId,
  loserId,
  bet
) {
  if (
    winnerId === loserId ||
    !Number.isSafeInteger(bet) ||
    bet <= 0
  ) {
    throw new Error(
      'Invalid PvP settlement'
    );
  }

  try {
    await User.db.transaction(
      async session => {

        // Deduct loser coins

        const debit =
          await User.updateOne(
            {
              userId: loserId,

              isBanned: {
                $ne: true,
              },

              balance: {
                $gte: bet,
              },
            },

            {
              $inc: {
                balance: -bet,
              },
            },

            { session }
          );

        if (
          debit.matchedCount !== 1
        ) {
          throw new SettlementRejected();
        }

        // Credit winner coins

        const credit =
          await User.updateOne(
            {
              userId: winnerId,

              isBanned: {
                $ne: true,
              },

              balance: {
                $gte: bet,

                $lte:
                  Number.MAX_SAFE_INTEGER -
                  bet,
              },
            },

            {
              $inc: {
                balance: bet,
              },
            },

            { session }
          );

        if (
          credit.matchedCount !== 1
        ) {
          throw new SettlementRejected();
        }
      }
    );

    return true;

  } catch (err) {
    if (
      err instanceof SettlementRejected
    ) {
      return false;
    }

    throw err;
  }
}

// ======================================
// SAFE COMPONENT COLLECTOR
// ======================================

async function collectRound(
  msg,
  timeout,
  allowedUsers,
  allowedActions,
  handler,
  payload
) {
  const collector =
    msg.createMessageComponentCollector({
      time: timeout,
    });

  let busy = false;
  let task = Promise.resolve();

  let handlerFailed = false;

  const completed =
    new Promise(resolve => {

      collector.on(
        'end',
        (_, reason) => {

          void task.then(
            () => resolve(
              handlerFailed
                ? 'error'
                : reason
            )
          );
        }
      );
    });

  collector.on('collect', i => {

    // Player validation

    if (
      !allowedUsers.includes(
        i.user.id
      )
    ) {
      void privateReply(
        i,

        L(
          i.user.id,
          '❌ သင့်ပွဲမဟုတ်ပါ။',
          '❌ This is not your game.'
        )
      );

      return;
    }

    // Action validation

    if (
      !allowedActions.includes(
        i.customId
      )
    ) {
      void privateReply(
        i,

        L(
          i.user.id,
          '❌ ဤခလုတ် အသုံးပြု၍မရပါ။',
          '❌ Invalid action.'
        )
      );

      return;
    }

    // Double click protection

    if (
      collector.ended ||
      busy
    ) {
      void privateReply(
        i,

        L(
          i.user.id,
          '⏳ လုပ်ဆောင်နေဆဲ ဖြစ်ပါသည်။',
          '⏳ Processing an action.'
        )
      );

      return;
    }

    busy = true;

    task = Promise.resolve()
      .then(async () => {

        const reason =
          await handler(
            i,
            collector
          );

        if (
          typeof reason === 'string' &&
          !collector.ended
        ) {
          collector.stop(reason);
        }

      })
      .catch(err => {

        handlerFailed = true;

        logError(
          'Collector',
          err
        );

        if (!collector.ended) {
          collector.stop('error');
        }

      })
      .finally(() => {
        busy = false;
      });
  });

  try {
    await msg.edit(payload);

  } catch (err) {

    handlerFailed = true;

    logError(
      'Enable Buttons',
      err
    );

    if (!collector.ended) {
      collector.stop('error');
    }
  }

  return completed;
}

// ======================================
// SOLO SHAN KOE MEE
// ======================================

async function playSolo(
  message,
  user,
  bet
) {
  const uid = message.author.id;
  const name = message.author.username;

  if (!(await eligible(uid, bet))) {
    return message.reply(
      rejectedPayload(user)
    );
  }

  const deck = createShuffledDeck();

  const playerHand = [
    deck.pop(),
    deck.pop(),
  ];

  const dealerHand = [
    deck.pop(),
    deck.pop(),
  ];

  // ====================================
  // SOLO EMBED
  // ====================================

  function buildEmbed(
    status,
    color = '#E67E22',
    revealDealer = false
  ) {
    const pEval =
      evaluateSkm(
        playerHand,
        user
      );

    const dEval =
      evaluateSkm(
        dealerHand,
        user
      );

    return new EmbedBuilder()
      .setColor(color)

      .setTitle(
        L(
          user,
          `🎴 ${name} ၏ ရှမ်းကိုးမီး`,
          `🎴 ${name}'s Shan Koe Mee`
        )
      )

      .setDescription(status)

      .addFields(
        {
          name: L(
            user,
            '💰 လောင်းကြေး',
            '💰 Bet'
          ),

          value:
            `**${bet.toLocaleString()} coins**`,

          inline: false,
        },
        {
          name: L(
            user,
            `🧑 သင့်ဖဲ (${pEval.label})`,
            `🧑 Your Hand (${pEval.label})`
          ),

          value:
            formatHand(playerHand),

          inline: true,
        },
        {
          name: revealDealer
            ? L(
                user,
                `🤖 ဒိုင်ဖဲ (${dEval.label})`,
                `🤖 Dealer (${dEval.label})`
              )
            : '🤖 Dealer (?)',

          value: revealDealer
            ? formatHand(dealerHand)
            : '`[ ❓ ]` `[ ❓ ]`',

          inline: true,
        }
      );
  }

  // ====================================
  // SOLO BUTTONS
  // ====================================

  const row =
    new ActionRowBuilder()
      .addComponents(
        new ButtonBuilder()
          .setCustomId('skm_draw')

          .setLabel(
            L(
              user,
              '🃏 ဆွဲမည်',
              '🃏 Draw'
            )
          )

          .setStyle(
            ButtonStyle.Success
          ),

        new ButtonBuilder()
          .setCustomId('skm_stay')

          .setLabel(
            L(
              user,
              '🛑 ရပ်မည်',
              '🛑 Stay'
            )
          )

          .setStyle(
            ButtonStyle.Danger
          )
      );

  const gameMsg =
    await message.reply({
      embeds: [
        buildEmbed(
          L(
            user,
            '🎴 ပွဲစတင်နေပါသည်။',
            '🎴 Starting game.'
          )
        ),
      ],

      components: [],
    });

  let reason = 'natural';

  // ====================================
  // NATURAL DO
  // ====================================

  if (
    !evaluateSkm(playerHand).isDo &&
    !evaluateSkm(dealerHand).isDo
  ) {

    reason = await collectRound(
      gameMsg,

      SOLO_TIMEOUT,

      [uid],

      [
        'skm_draw',
        'skm_stay',
      ],

      async (i, collector) => {

        await i.deferUpdate();

        if (collector.ended) {
          return;
        }

        if (
          i.customId === 'skm_draw'
        ) {
          playerHand.push(
            deck.pop()
          );

          return 'draw';
        }

        return 'stay';
      },

      {
        embeds: [
          buildEmbed(
            L(
              user,
              '၃ ချပ်မြောက် ဆွဲမည် သို့မဟုတ် ရပ်မည် ရွေးချယ်ပါ။ *(၃၀ စက္ကန့်အတွင်း)*',
              'Draw a third card or stay. *(30 seconds)*'
            )
          ),
        ],

        components: [row],
      }
    );
  }

  if (
    ![
      'natural',
      'draw',
      'stay',
      'time',
    ].includes(reason)
  ) {
    return safeEdit(
      gameMsg,
      cancelledPayload(user)
    );
  }

  // ====================================
  // DEALER LOGIC
  // ====================================

  const pEval =
    evaluateSkm(
      playerHand,
      user
    );

  const initialDealer =
    evaluateSkm(
      dealerHand,
      user
    );

  if (
    !pEval.isDo &&
    !initialDealer.isDo &&
    initialDealer.points <= 4
  ) {
    dealerHand.push(
      deck.pop()
    );
  }

  const dEval =
    evaluateSkm(
      dealerHand,
      user
    );

  // Solo uses points and multiplier.
  // Exact ties belong to the dealer.

  const cmp =
    compareSkmHands(
      playerHand,
      dealerHand,
      false
    );

  const playerWon = cmp > 0;

  // ====================================
  // ORIGINAL SOLO MULTIPLIER
  // ====================================

  const soloMult =
    pEval.mult === 3
      ? 2
      : pEval.mult === 2
        ? 1.5
        : 1;

  const net = playerWon
    ? Math.floor(bet * soloMult)
    : -bet;

  // ====================================
  // ATOMIC SETTLEMENT
  // ====================================

  let settled;

  try {
    settled = await settleSolo(
      uid,
      bet,
      net
    );

  } catch (err) {

    logError(
      'Solo Settlement',
      err
    );

    return safeEdit(
      gameMsg,
      errorPayload(user)
    );
  }

  if (!settled) {
    return safeEdit(
      gameMsg,
      rejectedPayload(user)
    );
  }

  // ====================================
  // SOLO RESULT
  // ====================================

  let tieNote = '';

  if (
    pEval.isDo === dEval.isDo &&
    pEval.points === dEval.points
  ) {
    if (pEval.mult !== dEval.mult) {

      tieNote = playerWon
        ? L(
            user,
            '\n✨ အမှတ်တူ အဆပိုကြီး၍ အနိုင်ရပါသည်။',
            '\n✨ Won tie with higher multiplier.'
          )
        : L(
            user,
            '\n✨ ဒိုင်အဆပိုကြီး၍ ရှုံးပါသည်။',
            '\n✨ Dealer won with higher multiplier.'
          );

    } else {

      tieNote = L(
        user,
        '\n⚖️ အမှတ်နှင့် အဆတူ၍ ဒိုင်စားပါသည်။',
        '\n⚖️ Dealer wins exact ties.'
      );
    }
  }

  let status = playerWon
    ? L(
        user,

        `🎉 **အနိုင်ရရှိပါတယ်!**\n` +
        `📈 အမြတ်အဆ: **${soloMult}x**\n` +
        `💰 အမြတ်: **+${net.toLocaleString()} coins**`,

        `🎉 **You Won!**\n` +
        `📈 Profit multiplier: **${soloMult}x**\n` +
        `💰 Profit: **+${net.toLocaleString()} coins**`
      )
    : L(
        user,

        `💸 **ရှုံးသွားပါတယ်!**\n` +
        `🤖 ဒိုင်: **${dEval.label}**\n` +
        `💰 **-${bet.toLocaleString()} coins**`,

        `💸 **You Lost!**\n` +
        `🤖 Dealer: **${dEval.label}**\n` +
        `💰 **-${bet.toLocaleString()} coins**`
      );

  status += tieNote;

  if (reason === 'time') {
    status = L(
      user,
      '⏳ အချိန်စေ့သဖြင့် အလိုအလျောက် ရပ်လိုက်ပါသည်။\n\n',
      '⏳ Timed out — automatically stayed.\n\n'
    ) + status;
  }

  const finalEmbed =
    buildEmbed(
      status,

      playerWon
        ? '#2ECC71'
        : '#E74C3C',

      true
    );

  await publishResult(
    message,
    gameMsg,
    finalEmbed
  );
}

// ======================================
// PVP SHAN KOE MEE
// ======================================

async function playPvp(
  message,
  user,
  opponent,
  bet
) {
  const uid = message.author.id;
  const oid = opponent.id;

  let opponentToken = null;

  if (
    activeGambling.has(oid) ||
    processingUsers.has(oid)
  ) {
    return message.reply(
      L(
        user,
        '⏳ ပြိုင်ဘက်သည် အခြားလုပ်ဆောင်ချက် ရှိနေပါသည်။',
        '⏳ Opponent is busy.'
      )
    );
  }

  const oppUser =
    await getUser(
      oid,
      opponent.username
    );

  if (
    oppUser.isBanned ||
    oppUser.balance < bet
  ) {
    return message.reply(
      rejectedPayload(user)
    );
  }

  // ====================================
  // CHALLENGE EMBED
  // ====================================

  const inviteEmbed =
    new EmbedBuilder()
      .setColor('#9B59B6')

      .setTitle(
        '🎴 Shan Koe Mee PvP'
      )

      .setDescription(
        L(
          user,

          `**${message.author.username}** VS **${opponent.username}**\n\n` +
          `💰 လောင်းကြေး: **${bet.toLocaleString()} coins** စီ\n` +
          `🏆 စုစုပေါင်း: **${(bet * 2).toLocaleString()} coins**\n` +
          '⏳ စက္ကန့် ၃၀ အတွင်း လက်ခံပါ။',

          `**${message.author.username}** VS **${opponent.username}**\n\n` +
          `💰 Bet: **${bet.toLocaleString()} coins** each\n` +
          `🏆 Total pot: **${(bet * 2).toLocaleString()} coins**\n` +
          '⏳ Accept within 30 seconds.'
        )
      );

  const inviteRow =
    new ActionRowBuilder()
      .addComponents(
        new ButtonBuilder()
          .setCustomId(
            'skmpvp_accept'
          )
          .setLabel('⚔️ Accept')
          .setStyle(
            ButtonStyle.Success
          ),

        new ButtonBuilder()
          .setCustomId(
            'skmpvp_reject'
          )
          .setLabel('❌ Reject')
          .setStyle(
            ButtonStyle.Danger
          )
      );

  const gameMsg =
    await message.reply({
      content: `<@${oid}>`,

      embeds: [
        inviteEmbed,
      ],

      components: [],
    });

  try {

    // ==================================
    // INVITATION COLLECTOR
    // ==================================

    const inviteReason =
      await collectRound(
        gameMsg,

        INVITE_TIMEOUT,

        [uid, oid],

        [
          'skmpvp_accept',
          'skmpvp_reject',
        ],

        async (i, collector) => {

          if (
            i.customId ===
            'skmpvp_reject'
          ) {
            await i.deferUpdate();

            if (collector.ended) {
              return;
            }

            return 'rejected';
          }

          if (i.user.id !== oid) {

            await privateReply(
              i,

              L(
                i.user.id,
                '❌ စိန်ခေါ်ခံရသူသာ လက်ခံနိုင်ပါသည်။',
                '❌ Only the opponent can accept.'
              )
            );

            return;
          }

          if (
            processingUsers.has(oid) ||
            activeGambling.has(oid)
          ) {

            await privateReply(
              i,

              L(
                i.user.id,
                '⏳ အခြားလုပ်ဆောင်ချက် ပြီးဆုံးမှ လက်ခံပါ။',
                '⏳ Finish your current action first.'
              )
            );

            return;
          }

          opponentToken =
            activeGambling.acquire(oid);

          if (!opponentToken) {

            await privateReply(
              i,

              L(
                i.user.id,
                '⏳ အခြားပွဲ ရှိနေပါသည်။',
                '⏳ Another game is active.'
              )
            );

            return;
          }

          await i.deferUpdate();

          if (collector.ended) {
            return;
          }

          return 'accepted';
        },

        {
          embeds: [
            inviteEmbed,
          ],

          components: [
            inviteRow,
          ],
        }
      );

    if (
      inviteReason !== 'accepted'
    ) {
      return await safeEdit(
        gameMsg,

        resultPayload(
          inviteReason === 'rejected'
            ? L(
                user,
                '❌ စိန်ခေါ်မှု ပယ်ဖျက်လိုက်ပါပြီ။',
                '❌ Challenge cancelled.'
              )
            : L(
                user,
                '⏳ စိန်ခေါ်မှု သက်တမ်းကုန်ဆုံး သို့မဟုတ် ပျက်ပြယ်သွားပါပြီ။',
                '⏳ Challenge expired or was cancelled.'
              )
        )
      );
    }

    // ==================================
    // FRESH BALANCE CHECK
    // ==================================

    const checks =
      await Promise.all([
        eligible(uid, bet),
        eligible(oid, bet),
      ]);

    if (!checks.every(Boolean)) {
      return await safeEdit(
        gameMsg,
        rejectedPayload(user)
      );
    }

    // ==================================
    // DEAL CARDS
    // ==================================

    const deck =
      createShuffledDeck();

    const p1 = {
      id: uid,
      name: message.author.username,

      hand: [
        deck.pop(),
        deck.pop(),
      ],

      done: false,
    };

    const p2 = {
      id: oid,
      name: opponent.username,

      hand: [
        deck.pop(),
        deck.pop(),
      ],

      done: false,
    };

    // Natural Do automatically stays

    p1.done =
      evaluateSkm(p1.hand).isDo;

    p2.done =
      evaluateSkm(p2.hand).isDo;

    const players = new Map([
      [p1.id, p1],
      [p2.id, p2],
    ]);

    // ==================================
    // PUBLIC STATUS
    // ==================================

    function playerStatus(player) {

      return player.done
        ? L(
            user,

            `✅ အဆင်သင့်ဖြစ်ပြီ (${player.hand.length} ချပ်)`,

            `✅ Ready (${player.hand.length} cards)`
          )
        : L(
            user,

            `⏳ စဉ်းစားနေဆဲ (${player.hand.length} ချပ်)`,

            `⏳ Deciding (${player.hand.length} cards)`
          );
    }

    // ==================================
    // PVP EMBED
    // ==================================

    function buildPvpEmbed() {

      return new EmbedBuilder()
        .setColor('#F39C12')

        .setTitle(
          `🎴 ${p1.name} VS ${p2.name}`
        )

        .setDescription(
          L(
            user,

            `💰 လောင်းကြေး: **${bet.toLocaleString()} coins** စီ\n` +
            '👁️ ကိုယ့်ဖဲကြည့်ပြီး တစ်ချပ်ထပ်ဆွဲမည် သို့မဟုတ် ရပ်မည် ရွေးပါ။\n' +
            '⏳ ၄၅ စက္ကန့်အတွင်း ကစားပါ။',

            `💰 Bet: **${bet.toLocaleString()} coins** each\n` +
            '👁️ View your hand, then draw or stay.\n' +
            '⏳ Play within 45 seconds.'
          )
        )

        .addFields(
          {
            name: `🧑 ${p1.name}`,
            value: playerStatus(p1),
            inline: true,
          },
          {
            name: `🧑 ${p2.name}`,
            value: playerStatus(p2),
            inline: true,
          }
        );
    }

    // ==================================
    // PVP BUTTONS
    // ==================================

    function buildPvpRow() {

      return new ActionRowBuilder()
        .addComponents(
          new ButtonBuilder()
            .setCustomId(
              'skmpvp_view'
            )

            .setLabel(
              L(
                user,
                '👁️ ကိုယ့်ဖဲကြည့်မည်',
                '👁️ View Hand'
              )
            )

            .setStyle(
              ButtonStyle.Primary
            ),

          new ButtonBuilder()
            .setCustomId(
              'skmpvp_draw'
            )

            .setLabel(
              L(
                user,
                '🃏 ဆွဲမည်',
                '🃏 Draw'
              )
            )

            .setStyle(
              ButtonStyle.Success
            ),

          new ButtonBuilder()
            .setCustomId(
              'skmpvp_stay'
            )

            .setLabel(
              L(
                user,
                '🛑 ရပ်မည်',
                '🛑 Stay'
              )
            )

            .setStyle(
              ButtonStyle.Danger
            )
        );
    }

    let reason = 'finished';

    // ==================================
    // PVP PLAYER ACTIONS
    // ==================================

    if (!(p1.done && p2.done)) {

      reason =
        await collectRound(
          gameMsg,

          PVP_TIMEOUT,

          [uid, oid],

          [
            'skmpvp_view',
            'skmpvp_draw',
            'skmpvp_stay',
          ],

          async (i, collector) => {

            const actor =
              players.get(i.user.id);

            if (!actor) return;

            // ==========================
            // PRIVATE HAND
            // ==========================

            if (
              i.customId ===
              'skmpvp_view'
            ) {

              const e =
                evaluateSkm(
                  actor.hand,
                  i.user.id
                );

              const note = e.isDo
                ? L(
                    i.user.id,
                    '\n🔥 ဒိုကျနေသဖြင့် အလိုအလျောက် ရပ်ပြီးပါပြီ။',
                    '\n🔥 Natural Do — automatically stayed.'
                  )
                : '';

              await privateReply(
                i,

                L(
                  i.user.id,

                  `🎴 သင့်ဖဲ **(${e.label})**\n${formatHand(actor.hand)}${note}`,

                  `🎴 Your Hand **(${e.label})**\n${formatHand(actor.hand)}${note}`
                )
              );

              return;
            }

            // ==========================
            // DOUBLE ACTION PROTECTION
            // ==========================

            if (actor.done) {

              await privateReply(
                i,

                L(
                  i.user.id,
                  '✅ ရွေးချယ်ပြီးသား ဖြစ်ပါသည်။',
                  '✅ You already locked in.'
                )
              );

              return;
            }

            // Acknowledge first

            await i.deferReply({
              flags: EPHEMERAL_FLAG,
            });

            if (collector.ended) {

              await i.editReply(
                L(
                  i.user.id,
                  '⏳ ပွဲပြီးဆုံးသွားပါပြီ။',
                  '⏳ The game has ended.'
                )
              ).catch(() => {});

              return;
            }

            // ==========================
            // DRAW THIRD CARD
            // ==========================

            if (
              i.customId ===
              'skmpvp_draw' &&
              actor.hand.length === 2
            ) {
              actor.hand.push(
                deck.pop()
              );
            }

            // Both draw and stay
            // end the player's turn

            actor.done = true;

            const e =
              evaluateSkm(
                actor.hand,
                i.user.id
              );

            await i.editReply(
              L(
                i.user.id,

                `✅ ရွေးချယ်ပြီးပါပြီ။\n🎴 **${e.label}**\n${formatHand(actor.hand)}`,

                `✅ Choice locked in.\n🎴 **${e.label}**\n${formatHand(actor.hand)}`
              )
            ).catch(err =>
              logError(
                'Private Hand Update',
                err
              )
            );

            if (
              p1.done &&
              p2.done
            ) {
              return 'finished';
            }

            if (!collector.ended) {

              await gameMsg.edit({
                content: '',

                embeds: [
                  buildPvpEmbed(),
                ],

                components: [
                  buildPvpRow(),
                ],
              });
            }
          },

          {
            content: '',

            embeds: [
              buildPvpEmbed(),
            ],

            components: [
              buildPvpRow(),
            ],
          }
        );
    }

    // ==================================
    // CANCEL WITHOUT COIN LOSS
    // ==================================

    if (
      ![
        'finished',
        'time',
      ].includes(reason)
    ) {

      return await safeEdit(
        gameMsg,
        cancelledPayload(user)
      );
    }

    // ==================================
    // PVP HAND COMPARISON
    // ==================================

    const e1 =
      evaluateSkm(
        p1.hand,
        user
      );

    const e2 =
      evaluateSkm(
        p2.hand,
        user
      );

    // PvP also compares highest card.

    const cmp =
      compareSkmHands(
        p1.hand,
        p2.hand,
        true
      );

    let status;
    let color = '#95A5A6';

    // ==================================
    // DRAW
    // ==================================

    if (cmp === 0) {

      status = L(
        user,

        '🤝 **သရေကျပါတယ်!**\n' +
        '💰 နှစ်ဖက်လုံး Coins မဆုံးရှုံးပါ။',

        '🤝 **Draw!**\n' +
        '💰 Neither player lost any coins.'
      );

    } else {

      // ================================
      // WINNER AND LOSER
      // ================================

      const winner =
        cmp > 0 ? p1 : p2;

      const loser =
        cmp > 0 ? p2 : p1;

      // ================================
      // PVP ATOMIC SETTLEMENT
      // ================================

      let settled;

      try {
        settled =
          await settlePvp(
            winner.id,
            loser.id,
            bet
          );

      } catch (err) {

        logError(
          'PvP Settlement',
          err
        );

        return await safeEdit(
          gameMsg,
          errorPayload(user)
        );
      }

      if (!settled) {

        return await safeEdit(
          gameMsg,
          rejectedPayload(user)
        );
      }

      status = L(
        user,

        `🏆 **${winner.name}** အနိုင်ရရှိပါတယ်!\n\n` +
        `💰 အမြတ်: **+${bet.toLocaleString()} coins**\n` +
        `💸 ${loser.name}: **-${bet.toLocaleString()} coins**`,

        `🏆 **${winner.name}** wins!\n\n` +
        `💰 Profit: **+${bet.toLocaleString()} coins**\n` +
        `💸 ${loser.name}: **-${bet.toLocaleString()} coins**`
      );

      color = '#2ECC71';
    }

    if (reason === 'time') {

      status = L(
        user,

        '⏳ အချိန်စေ့သဖြင့် မရွေးချယ်ရသေးသူများကို Stay အဖြစ် သတ်မှတ်ပါသည်။\n\n',

        '⏳ Time expired. Remaining players automatically stayed.\n\n'

      ) + status;
    }

    // ==================================
    // FINAL RESULT
    // ==================================

    const finalEmbed =
      new EmbedBuilder()
        .setColor(color)

        .setTitle(
          L(
            user,
            '🎴 ရှမ်းကိုးမီး ပွဲရလဒ်',
            '🎴 Shan Koe Mee Result'
          )
        )

        .setDescription(status)

        .addFields(
          {
            name:
              `🧑 ${p1.name} (${e1.label})`,

            value:
              formatHand(p1.hand),

            inline: true,
          },
          {
            name:
              `🧑 ${p2.name} (${e2.label})`,

            value:
              formatHand(p2.hand),

            inline: true,
          }
        );

    await publishResult(
      message,
      gameMsg,
      finalEmbed
    );

  } catch (err) {

    logError(
      'PvP Error',
      err
    );

    await safeEdit(
      gameMsg,
      errorPayload(user)
    );

  } finally {

    // Only release this game's token

    if (opponentToken) {

      activeGambling.release(
        oid,
        opponentToken
      );
    }
  }
}

// ======================================
// COMMAND EXPORT
// ======================================

module.exports = [
  {
    names: ['skm', 'shan'],

    async execute(
      message,
      args,
      user
    ) {
      const uid = message.author.id;

      // ==================================
      // LOCK SYSTEM COMPATIBILITY
      // ==================================

      if (
        typeof activeGambling.acquire
          !== 'function' ||

        typeof activeGambling.release
          !== 'function' ||

        !processingUsers
      ) {

        return message.reply(
          '⚠️ Update utils/gamblingState.js first.'
        );
      }

      // ==================================
      // ACTIVE GAME CHECK
      // ==================================

      if (activeGambling.has(uid)) {

        return message.reply(
          L(
            user,
            '🎴 သင်သည် အခြားပွဲတစ်ခု ကစားနေဆဲ ဖြစ်ပါသည်။',
            '🎴 You already have an active game.'
          )
        );
      }

      const {
        opponent,
        betArg,
      } =
        extractBetAndOpponent(
          message,
          args
        );

      const {
        bet,
        error,
      } =
        validateBet(
          betArg,

          user.balance,

          'Solo: `Kskm 1000` | PvP: `Kskm @User 1000`',

          user
        );

      if (error) {
        return message.reply(error);
      }

      // ==================================
      // OPPONENT VALIDATION
      // ==================================

      if (opponent) {

        if (opponent.bot) {

          return message.reply(
            L(
              user,
              '❌ Bot များကို စိန်ခေါ်၍ မရပါ။',
              '❌ You cannot challenge bots.'
            )
          );
        }

        if (opponent.id === uid) {

          return message.reply(
            L(
              user,
              '❌ ကိုယ့်ကိုယ်ကိုယ် စိန်ခေါ်၍ မရပါ။',
              '❌ You cannot challenge yourself.'
            )
          );
        }
      }

      // ==================================
      // ACQUIRE TOKEN LOCK
      // ==================================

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

      try {

        if (opponent) {

          return await playPvp(
            message,
            user,
            opponent,
            bet
          );
        }

        return await playSolo(
          message,
          user,
          bet
        );

      } catch (err) {

        logError(
          'Command Error',
          err
        );

        return message.reply(
          L(
            user,
            '⚠️ ရှမ်းကိုးမီး အမှားဖြစ်ပွားပါသည်။ လက်ကျန်ငွေ စစ်ဆေးပါ။',
            '⚠️ Shan Koe Mee error. Check your balance.'
          )
        ).catch(() => {});

      } finally {

        activeGambling.release(
          uid,
          token
        );
      }
    },
  },
];