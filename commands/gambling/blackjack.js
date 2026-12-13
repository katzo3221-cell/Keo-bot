const { isAuthorized, authorizationRequired } = require('../../utils/authorization');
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
  getMaxBet,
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

// ==========================================
// BLACKJACK HAND CALCULATION
// ==========================================

function score(hand) {
  let total = 0;
  let aces = 0;

  for (const c of hand) {

    if (c.rank === 'A') {
      total += 11;
      aces++;

    } else if (
      ['J', 'Q', 'K'].includes(c.rank)
    ) {
      total += 10;

    } else {
      total += Number(c.rank);
    }
  }

  while (total > 21 && aces > 0) {
    total -= 10;
    aces--;
  }

  return total;
}

// ==========================================
// NATURAL BLACKJACK
// ==========================================

function natural(hand) {
  return (
    hand.length === 2 &&
    score(hand) === 21
  );
}

// ==========================================
// SOLO PAYOUT
// ==========================================

function soloPayout(p, d, bet) {
  const a = score(p);
  const b = score(d);

  if (a > 21) return 0;

  if (natural(p)) {
    return natural(d)
      ? bet
      : Math.floor(bet * 2.5);
  }

  if (natural(d)) return 0;

  if (b > 21 || a > b) {
    return bet * 2;
  }

  if (a === b) return bet;

  return 0;
}

// ==========================================
// PVP WINNER
// ==========================================

function pvpWinner(p1, p2) {
  const a = score(p1.hand);
  const b = score(p2.hand);

  if (a > 21 && b > 21) return null;

  if (a > 21) return p2;
  if (b > 21) return p1;

  if (a !== b) {
    return a > b ? p1 : p2;
  }

  if (
    natural(p1.hand) !==
    natural(p2.hand)
  ) {
    return natural(p1.hand)
      ? p1
      : p2;
  }

  return null;
}

// ==========================================
// EPHEMERAL MESSAGE
// ==========================================

async function privateReply(i, content) {
  try {
    if (i.deferred || i.replied) {
      return await i.followUp({
        content,
        flags: EPHEMERAL_FLAG,
      });
    }

    return await i.reply({
      content,
      flags: EPHEMERAL_FLAG,
    });

  } catch (err) {
    console.error(
      'Blackjack Private Reply:',
      err
    );
  }
}

// ==========================================
// SAFE MESSAGE EDIT
// ==========================================

async function safeEdit(msg, payload) {
  try {
    await msg.edit(payload);
    return true;

  } catch (err) {
    console.error(
      'Blackjack Message Edit:',
      err
    );

    return false;
  }
}

// ==========================================
// CHECK PLAYER BALANCE
// ==========================================

async function eligible(uid, bet) {
  const user = await User.findOne({
    userId: uid,
  }).lean();

  return Boolean(
    user &&
    !user.isBanned &&
    Number.isSafeInteger(user.balance) &&
    user.balance >= bet && bet <= getMaxBet(user)
  );
}

// ==========================================
// SOLO ATOMIC SETTLEMENT
// ==========================================

async function settleSolo(
  uid,
  bet,
  payout
) {
  const net = payout - bet;

  if (
    !Number.isSafeInteger(bet) ||
    !Number.isSafeInteger(payout) ||
    bet <= 0 ||
    payout < 0
  ) {
    throw new Error(
      'Invalid Blackjack settlement'
    );
  }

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
// PVP TRANSACTION
// ==========================================

class SettlementRejected extends Error {
  constructor() {
    super('Blackjack settlement rejected');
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

// ==========================================
// SAFE INTERACTION COLLECTOR
// ==========================================

async function collectRound(
  msg,
  timeout,
  allowedUsers,
  actions,
  handler,
  payload
) {
  const collector =
    msg.createMessageComponentCollector({
      time: timeout,
    });

  const pvp = actions.includes('bjpvp_hit');
  const pending = new Set();
  const busy = new Set();
  const validReasons = new Set(['accepted','rejected','stand','bust','finished']);
  const completed = new Promise(resolve => {
    collector.on('end', (_, reason) => {
      void Promise.allSettled([...pending]).then(() => resolve(reason));
    });
  });
  collector.on('collect', i => {
    const uid = i.user.id;
    if (!allowedUsers.includes(uid) || !actions.includes(i.customId)) {
      void privateReply(i, L(uid, '❌ သင့်ပွဲမဟုတ်ပါ။', '❌ Invalid game action.')); return;
    }
    const view = i.customId === 'bjpvp_view';
    const key = pvp ? uid : 'shared';
    if (collector.ended || (!view && busy.has(key))) {
      void privateReply(i, L(uid, '⏳ လုပ်ဆောင်နေဆဲ ဖြစ်ပါတယ်။', '⏳ Processing or game ended.')); return;
    }
    if (!view) busy.add(key);
    const task = Promise.resolve().then(async () => {
      if (collector.ended) return privateReply(i, 'Game ended.');
      const reason = await handler(i, collector);
      if (typeof reason === 'string' && validReasons.has(reason) && !collector.ended) collector.stop(reason);
    }).catch(async err => {
      console.error('Blackjack Collector:', err);
      if (!collector.ended) await privateReply(i, L(uid, '⚠️ ထပ်စမ်းပါ။', '⚠️ Action failed. Try again.'));
    }).finally(() => { if (!view) busy.delete(key); pending.delete(task); });
    pending.add(task);
  });

  try {
    await msg.edit(payload);

  } catch (err) {

    console.error(
      'Blackjack Enable Buttons:',
      err
    );

    if (!collector.ended) {
      collector.stop('error');
    }
  }

  return completed;
}

// ==========================================
// SIMPLE RESULT EMBED
// ==========================================

function resultPayload(
  description,
  color = '#95A5A6'
) {
  return {
    content: '',

    embeds: [
      new EmbedBuilder()
        .setColor(color)
        .setDescription(description),
    ],

    components: [],
  };
}

// ==========================================
// CANCELLED GAME
// ==========================================

function cancelledPayload(user) {
  return resultPayload(
    L(
      user,
      '⚠️ ပွဲပျက်ပြယ်သွားပါပြီ။ Coins ဖြတ်ယူထားခြင်း မရှိပါ။',
      '⚠️ Game cancelled. No coins deducted.'
    ),

    '#95A5A6'
  );
}

// ==========================================
// SETTLEMENT REJECTED
// ==========================================

function rejectedPayload(user) {
  return resultPayload(
    L(
      user,
      '❌ လက်ကျန်ငွေ မလုံလောက်ခြင်း သို့မဟုတ် ကစားခွင့်မရှိခြင်းကြောင့် ပွဲပျက်ပြယ်ပါသည်။',
      '❌ Match cancelled. Insufficient balance or player unavailable.'
    ),

    '#E74C3C'
  );
}

// ==========================================
// SOLO BLACKJACK
// ==========================================

async function playSolo(
  message,
  user,
  bet
) {
  const uid = message.author.id;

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

  // ========================================
  // BUILD SOLO EMBED
  // ========================================

  function buildEmbed(
    status,
    color = '#2B2D31',
    revealDealer = false
  ) {
    const pScore = score(playerHand);

    const dScore = revealDealer
      ? score(dealerHand)
      : '?';

    return new EmbedBuilder()
      .setColor(color)

      .setTitle(
        L(
          user,
          `🃏 ${message.author.username} ၏ Blackjack`,
          `🃏 ${message.author.username}'s Blackjack`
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
            `🧑 သင့်ဖဲ (${pScore})`,
            `🧑 Your Hand (${pScore})`
          ),

          value: formatHand(playerHand),
          inline: true,
        },
        {
          name: `🤖 Dealer (${dScore})`,

          value: formatHand(
            dealerHand,
            !revealDealer
          ),

          inline: true,
        }
      );
  }

  // ========================================
  // SOLO BUTTONS
  // ========================================

  function buildRow() {
    return new ActionRowBuilder()
      .addComponents(

        new ButtonBuilder()
          .setCustomId('bj_hit')
          .setLabel(
            L(
              user,
              '🃏 Hit (ထပ်ဆွဲမည်)',
              '🃏 Hit'
            )
          )
          .setStyle(ButtonStyle.Success),

        new ButtonBuilder()
          .setCustomId('bj_stand')
          .setLabel(
            L(
              user,
              '🛑 Stand (ရပ်မည်)',
              '🛑 Stand'
            )
          )
          .setStyle(ButtonStyle.Danger)
      );
  }

  const playText = L(
    user,
    '🃏 စက္ကန့် ၃၀ အတွင်း Hit သို့မဟုတ် Stand ရွေးချယ်ပါ။',
    '🃏 Choose Hit or Stand within 30 seconds.'
  );

  const gameMsg = await message.reply({
    embeds: [
      buildEmbed(
        L(
          user,
          '🃏 ပွဲစတင်နေပါသည်။',
          '🃏 Starting game.'
        )
      ),
    ],

    components: [],
  });

  let reason = 'natural';

  // ========================================
  // PLAYER TURN
  // ========================================

  if (!natural(playerHand)) {

    reason = await collectRound(
      gameMsg,
      SOLO_TIMEOUT,
      [uid],
      ['bj_hit', 'bj_stand'],

      async (i, collector) => {

        // Acknowledge Discord first

        await i.deferUpdate();

        if (collector.ended) return;

        if (
          i.customId === 'bj_stand'
        ) {
          return 'stand';
        }

        if (
          i.customId === 'bj_hit'
        ) {
          playerHand.push(deck.pop());

          const total =
            score(playerHand);

          if (total > 21) {
            return 'bust';
          }

          if (total === 21) {
            return 'stand';
          }

          await gameMsg.edit({
            embeds: [
              buildEmbed(playText),
            ],

            components: [
              buildRow(),
            ],
          });
        }
      },

      {
        embeds: [
          buildEmbed(playText),
        ],

        components: [
          buildRow(),
        ],
      }
    );
  }

  // ========================================
  // CANCEL WITHOUT DEDUCTING COINS
  // ========================================

  if (
    ![
      'natural',
      'stand',
      'bust',
      'time',
    ].includes(reason)
  ) {
    return safeEdit(
      gameMsg,
      cancelledPayload(user)
    );
  }

  // ========================================
  // DEALER TURN
  // ========================================

  if (
    score(playerHand) <= 21 &&
    !natural(playerHand)
  ) {
    while (score(dealerHand) < 17) {
      dealerHand.push(deck.pop());
    }
  }

  const finalPlayer =
    score(playerHand);

  const finalDealer =
    score(dealerHand);

  const payout = soloPayout(
    playerHand,
    dealerHand,
    bet
  );

  const net = payout - bet;

  // ========================================
  // SETTLE ONLY ONCE
  // ========================================

  let settled;

  try {
    settled = await settleSolo(
      uid,
      bet,
      payout
    );

  } catch (err) {
    console.error(
      'Blackjack Solo Settlement:',
      err
    );

    return safeEdit(
      gameMsg,

      resultPayload(
        L(
          user,
          '⚠️ ငွေပေးချေမှု အတည်မပြုနိုင်ပါ။ ထပ်မကစားမီ လက်ကျန်ငွေ စစ်ပါ။',
          '⚠️ Settlement not confirmed. Check your balance before playing again.'
        ),

        '#E67E22'
      )
    );
  }

  if (!settled) {
    return safeEdit(
      gameMsg,
      rejectedPayload(user)
    );
  }

  // ========================================
  // SOLO FINAL RESULT
  // ========================================

  let status;
  let color;

  if (finalPlayer > 21) {

    status = L(
      user,

      `💥 **BUST! (${finalPlayer} မှတ်)**\n` +
      `💸 **-${bet.toLocaleString()} coins** ဆုံးရှုံးသွားပါတယ်။`,

      `💥 **BUST! (${finalPlayer} points)**\n` +
      `💸 You lost **${bet.toLocaleString()} coins**.`
    );

    color = '#E74C3C';

  } else if (payout === bet) {

    status = L(
      user,

      `🛡️ **သရေကျပါတယ် (Push)!**\n` +
      `💰 လောင်းကြေး **${bet.toLocaleString()} coins** မဆုံးရှုံးပါ။`,

      `🛡️ **Push (Draw)!**\n` +
      `💰 Your **${bet.toLocaleString()} coins** bet was not deducted.`
    );

    color = '#95A5A6';

  } else if (natural(playerHand)) {

    status = L(
      user,

      `🔥 **BLACKJACK! (2.5x)**\n` +
      `💰 အမြတ်: **+${net.toLocaleString()} coins**`,

      `🔥 **BLACKJACK! (2.5x)**\n` +
      `💰 Profit: **+${net.toLocaleString()} coins**`
    );

    color = '#FFD700';

  } else if (payout > bet) {

    status = L(
      user,

      `🎉 **အနိုင်ရရှိပါတယ်!**\n` +
      `💰 အမြတ်: **+${net.toLocaleString()} coins**\n` +
      `🃏 Dealer: ${finalDealer}`,

      `🎉 **You Won!**\n` +
      `💰 Profit: **+${net.toLocaleString()} coins**\n` +
      `🃏 Dealer: ${finalDealer}`
    );

    color = '#2ECC71';

  } else {

    status = L(
      user,

      `💸 **ရှုံးသွားပါတယ်!**\n` +
      `Dealer: ${finalDealer}\n` +
      `**-${bet.toLocaleString()} coins**`,

      `💸 **You Lost!**\n` +
      `Dealer: ${finalDealer}\n` +
      `**-${bet.toLocaleString()} coins**`
    );

    color = '#E74C3C';
  }

  if (reason === 'time') {

    status = L(
      user,
      '⏳ အချိန်စေ့သဖြင့် အလိုအလျောက် Stand လုပ်ပါသည်။\n\n',
      '⏳ Timed out — automatically stood.\n\n'
    ) + status;
  }

  await safeEdit(
    gameMsg,
    {
      embeds: [
        buildEmbed(
          status,
          color,
          true
        ),
      ],

      components: [],
    }
  );
}

// ==========================================
// PVP BLACKJACK
// ==========================================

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
        '⏳ ပြိုင်ဘက်သည် အခြားလုပ်ဆောင်ချက်ရှိနေပါသည်။',
        '⏳ Your opponent is busy.'
      )
    );
  }

  const oppUser = await getUser(
    oid,
    opponent.username
  );

  if (!isAuthorized(oppUser)) return message.reply(authorizationRequired(user));

  if (
    oppUser.isBanned ||
    oppUser.balance < bet || bet > getMaxBet(oppUser)
  ) {
    return message.reply(
      rejectedPayload(user)
    );
  }

  // ========================================
  // INVITATION EMBED
  // ========================================

  const inviteEmbed =
    new EmbedBuilder()
      .setColor('#9B59B6')

      .setTitle(
        '🃏 PvP Blackjack Challenge'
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
          .setCustomId('bjpvp_accept')
          .setLabel('🃏 Accept')
          .setStyle(ButtonStyle.Success),

        new ButtonBuilder()
          .setCustomId('bjpvp_reject')
          .setLabel('❌ Reject')
          .setStyle(ButtonStyle.Danger)
      );

  const gameMsg =
    await message.reply({
      content: `<@${oid}>`,
      embeds: [inviteEmbed],
      components: [],
    });

  try {

    // ======================================
    // INVITATION INTERACTIONS
    // ======================================

    const inviteReason =
      await collectRound(
        gameMsg,

        INVITE_TIMEOUT,

        [uid, oid],

        [
          'bjpvp_accept',
          'bjpvp_reject',
        ],

        async (i, collector) => {

          if (
            i.customId === 'bjpvp_reject'
          ) {
            await i.deferUpdate();

            if (collector.ended) return;

            return 'rejected';
          }

          if (i.user.id !== oid) {

            return privateReply(
              i,

              L(
                i.user.id,
                '❌ ပြိုင်ဘက်သာ လက်ခံနိုင်ပါသည်။',
                '❌ Only the challenged player can accept.'
              )
            );
          }

          if (
            processingUsers.has(oid) ||
            activeGambling.has(oid)
          ) {
            return privateReply(
              i,

              L(
                i.user.id,
                '⏳ အခြားလုပ်ဆောင်ချက် ပြီးဆုံးမှ လက်ခံပါ။',
                '⏳ Finish your current action first.'
              )
            );
          }

          opponentToken =
            activeGambling.acquire(oid);

          if (!opponentToken) {

            return privateReply(
              i,

              L(
                i.user.id,
                '⏳ အခြားပွဲရှိနေပါသည်။',
                '⏳ Another game is active.'
              )
            );
          }

          await i.deferUpdate();

          if (collector.ended) return;

          return 'accepted';
        },

        {
          embeds: [inviteEmbed],
          components: [inviteRow],
        }
      );

    // ======================================
    // REJECTED / EXPIRED INVITATION
    // ======================================

    if (inviteReason !== 'accepted') {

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

    // ======================================
    // FRESH BALANCE VALIDATION
    // ======================================

    const checks = await Promise.all([
      eligible(uid, bet),
      eligible(oid, bet),
    ]);

    if (!checks.every(Boolean)) {

      return await safeEdit(
        gameMsg,
        rejectedPayload(user)
      );
    }

    // ======================================
    // DEAL CARDS
    // ======================================

    const deck = createShuffledDeck();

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

    p1.done = natural(p1.hand);
    p2.done = natural(p2.hand);

    const players = new Map([
      [p1.id, p1],
      [p2.id, p2],
    ]);

    // ======================================
    // PLAYER STATUS
    // ======================================

    function playerStatus(p) {

      if (natural(p.hand)) {
        return '🔥 **BLACKJACK!**';
      }

      if (score(p.hand) > 21) {
        return '💥 **BUST!**';
      }

      if (p.done) {
        return L(
          user,
          '🛑 ရပ်ပြီး',
          '🛑 Standing'
        );
      }

      return L(
        user,
        '⏳ ကစားနေဆဲ',
        '⏳ Playing'
      );
    }

    // ======================================
    // PVP GAME EMBED
    // ======================================

    function buildPvpEmbed() {

      return new EmbedBuilder()
        .setColor('#F39C12')

        .setTitle(
          `🃏 ${p1.name} VS ${p2.name}`
        )

        .setDescription(
          L(
            user,

            `💰 လောင်းကြေး: **${bet.toLocaleString()} coins** စီ\n` +
            '👁️ ကိုယ့်ဖဲကြည့်ပြီး Hit သို့မဟုတ် Stand ရွေးပါ။\n' +
            '⏳ စက္ကန့် ၄၅ အတွင်း ကစားပါ။',

            `💰 Bet: **${bet.toLocaleString()} coins** each\n` +
            '👁️ View your hand, then Hit or Stand.\n' +
            '⏳ Play within 45 seconds.'
          )
        )

        .addFields(
          {
            name: `🧑 ${p1.name}`,

            value:
              `${playerStatus(p1)} (${p1.hand.length})`,

            inline: true,
          },
          {
            name: `🧑 ${p2.name}`,

            value:
              `${playerStatus(p2)} (${p2.hand.length})`,

            inline: true,
          }
        );
    }

    // ======================================
    // PVP BUTTONS
    // ======================================

    function buildPvpRow() {

      return new ActionRowBuilder()
        .addComponents(

          new ButtonBuilder()
            .setCustomId('bjpvp_view')

            .setLabel(
              L(
                user,
                '👁️ ကိုယ့်ဖဲကြည့်မည်',
                '👁️ View Hand'
              )
            )

            .setStyle(ButtonStyle.Primary),

          new ButtonBuilder()
            .setCustomId('bjpvp_hit')
            .setLabel('🃏 Hit')
            .setStyle(ButtonStyle.Success),

          new ButtonBuilder()
            .setCustomId('bjpvp_stand')
            .setLabel('🛑 Stand')
            .setStyle(ButtonStyle.Danger)
        );
    }

    let boardQueue = Promise.resolve();
    function updateBoard(collector) {
      boardQueue = boardQueue.then(async () => {
        if (!collector.ended && !(p1.done && p2.done)) await gameMsg.edit({content:'', embeds:[buildPvpEmbed()], components:[buildPvpRow()]});
      }).catch(err => console.error('Blackjack board:', err));
      return boardQueue;
    }
    let reason = 'finished';

    // ======================================
    // PVP PLAYER ACTIONS
    // ======================================

    if (!(p1.done && p2.done)) {

      reason = await collectRound(
        gameMsg,

        PVP_TIMEOUT,

        [uid, oid],

        [
          'bjpvp_view',
          'bjpvp_hit',
          'bjpvp_stand',
        ],

        async (i, collector) => {

          const actor =
            players.get(i.user.id);

          if (!actor) return;

          // ================================
          // PRIVATE HAND
          // ================================

          if (
            i.customId === 'bjpvp_view'
          ) {
            return privateReply(
              i,

              L(
                i.user.id,

                `🃏 သင့်ဖဲ **(${score(actor.hand)} မှတ်)**\n${formatHand(actor.hand)}`,

                `🃏 Your Hand **(${score(actor.hand)} points)**\n${formatHand(actor.hand)}`
              )
            );
          }

          if (actor.done) {

            return privateReply(
              i,

              L(
                i.user.id,
                '✅ သင့်အလှည့် ပြီးဆုံးပြီးသား ဖြစ်ပါတယ်။',
                '✅ Your turn is already finished.'
              )
            );
          }

          // Acknowledge before changing hand

          await i.deferReply({
            flags: EPHEMERAL_FLAG,
          });

          if (collector.ended) {

            await i.editReply(
              L(
                i.user.id,
                '⏳ အချိန်စေ့သွားပါပြီ။',
                '⏳ Game has ended.'
              )
            ).catch(() => {});

            return;
          }

          // ================================
          // HIT
          // ================================

          if (
            i.customId === 'bjpvp_hit'
          ) {

            actor.hand.push(deck.pop());

            if (
              score(actor.hand) >= 21
            ) {
              actor.done = true;
            }

          // ================================
          // STAND
          // ================================

          } else if (
            i.customId === 'bjpvp_stand'
          ) {
            actor.done = true;
          }

          const total = score(actor.hand);

          const note =
            total > 21
              ? '\n💥 **BUST!**'
              : actor.done
                ? '\n🛑 **Standing**'
                : '';

          await i.editReply(
            L(
              i.user.id,

              `🃏 သင့်ဖဲ **(${total} မှတ်)**\n${formatHand(actor.hand)}${note}`,

              `🃏 Your Hand **(${total} points)**\n${formatHand(actor.hand)}${note}`
            )
          ).catch(console.error);

          if (p1.done && p2.done) {
            return 'finished';
          }

          if (!collector.ended) await updateBoard(collector);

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

    // ======================================
    // CANCELLED GAME
    // ======================================

    if (
      !['finished', 'time']
        .includes(reason)
    ) {

      return await safeEdit(
        gameMsg,
        cancelledPayload(user)
      );
    }

    // ======================================
    // CALCULATE FINAL WINNER
    // ======================================

    const winner = pvpWinner(
      p1,
      p2
    );

    let status;
    let color = '#95A5A6';

    if (!winner) {

      status = L(
        user,

        '🤝 **သရေကျပါတယ် (Push)!**\n' +
        '💰 နှစ်ဦးလုံး Coins မဆုံးရှုံးပါ။',

        '🤝 **Push (Draw)!**\n' +
        '💰 Neither player lost any coins.'
      );

    } else {

      const loser =
        winner.id === p1.id
          ? p2
          : p1;

      // ====================================
      // ATOMIC PVP SETTLEMENT
      // ====================================

      let settled;

      try {

        settled = await settlePvp(
          winner.id,
          loser.id,
          bet
        );

      } catch (err) {

        console.error(
          'Blackjack PvP Settlement:',
          err
        );

        return await safeEdit(
          gameMsg,

          resultPayload(
            L(
              user,
              '⚠️ ငွေပေးချေမှု အတည်မပြုနိုင်ပါ။ နှစ်ဦးလုံး လက်ကျန်ငွေ စစ်ဆေးပါ။',
              '⚠️ Settlement not confirmed. Both players should check their balances.'
            ),

            '#E67E22'
          )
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

        `🏆 **${winner.name} အနိုင်ရရှိပါတယ်!**\n\n` +
        `💰 အမြတ်: **+${bet.toLocaleString()} coins**\n` +
        `💸 ${loser.name}: **-${bet.toLocaleString()} coins**`,

        `🏆 **${winner.name} wins!**\n\n` +
        `💰 Profit: **+${bet.toLocaleString()} coins**\n` +
        `💸 ${loser.name}: **-${bet.toLocaleString()} coins**`
      );

      color = '#2ECC71';
    }

    if (reason === 'time') {

      status = L(
        user,

        '⏳ အချိန်စေ့သဖြင့် ကျန်ကစားသမားများကို Stand အဖြစ် သတ်မှတ်ပါသည်။\n\n',

        '⏳ Time expired. Remaining players automatically stood.\n\n'

      ) + status;
    }

    // ======================================
    // FINAL PVP EMBED
    // ======================================

    const finalEmbed =
      new EmbedBuilder()
        .setColor(color)

        .setTitle(
          '🃏 PvP Blackjack Result'
        )

        .setDescription(status)

        .addFields(
          {
            name:
              `🧑 ${p1.name} (${score(p1.hand)})`,

            value: formatHand(p1.hand),

            inline: true,
          },
          {
            name:
              `🧑 ${p2.name} (${score(p2.hand)})`,

            value: formatHand(p2.hand),

            inline: true,
          }
        );

    await safeEdit(
      gameMsg,
      {
        content: '',

        embeds: [
          finalEmbed,
        ],

        components: [],
      }
    );

  } catch (err) {

    console.error(
      'Blackjack PvP Error:',
      err
    );

    await safeEdit(
      gameMsg,

      resultPayload(
        L(
          user,
          '⚠️ ပွဲလုပ်ဆောင်မှု အမှားဖြစ်ပွားပါသည်။ လက်ကျန်ငွေ စစ်ဆေးပါ။',
          '⚠️ A game error occurred. Check your balance.'
        ),

        '#E67E22'
      )
    );

  } finally {

    if (opponentToken) {

      activeGambling.release(
        oid,
        opponentToken
      );
    }
  }
}

// ==========================================
// COMMAND EXPORT
// ==========================================

module.exports = [
  {
    names: ['bj', 'blackjack'],

    async execute(message, args, user) {

      const uid = message.author.id;

      // ====================================
      // SHARED LOCK COMPATIBILITY
      // ====================================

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

      // ====================================
      // ACTIVE GAME PROTECTION
      // ====================================

      if (activeGambling.has(uid)) {

        return message.reply(
          L(
            user,
            '🃏 သင်သည် အခြားပွဲ ကစားနေဆဲ ဖြစ်ပါတယ်။',
            '🃏 You already have an active game.'
          )
        );
      }

      const {
        opponent,
        betArg,
      } = extractBetAndOpponent(
        message,
        args
      );

      const { bet, error } =
        validateBet(
          betArg,

          user.balance,

          'Solo: `Kbj 1000` | PvP: `Kbj @User 1000`',

          user
        );

      if (error) {
        return message.reply(error);
      }

      // ====================================
      // OPPONENT VALIDATION
      // ====================================

      if (opponent) {

        if (opponent.bot) {

          return message.reply(
            L(
              user,
              '❌ Bot များကို PvP စိန်ခေါ်၍ မရပါ။',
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

      // ====================================
      // ACQUIRE TOKEN LOCK
      // ====================================

      const token =
        activeGambling.acquire(uid);

      if (!token) {

        return message.reply(
          L(
            user,
            '⏳ အခြားပွဲရှိနေပါသည်။',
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

        console.error(
          'Blackjack Command Error:',
          err
        );

        return message.reply(
          L(
            user,
            '⚠️ Blackjack အမှားဖြစ်ပွားပါသည်။ ထပ်မကစားမီ လက်ကျန်ငွေ စစ်ဆေးပါ။',
            '⚠️ Blackjack error. Check your balance before playing again.'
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