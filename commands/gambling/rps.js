const { bridge: legacyDrain } = require('../../utils/legacyDrain');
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
} = require('../../utils/gamblingState');

const {
  L,
  isEn,
} = require('../../utils/i18n');

const EPHEMERAL_FLAG =
  MessageFlags?.Ephemeral ?? 64;

const INVITE_TIMEOUT = 30000;
const GAME_TIMEOUT = 45000;

const MOVES = [
  'rock',
  'paper',
  'scissors',
];

// ======================================
// RPS LABELS
// ======================================

function getRpsLabels(target) {
  return isEn(target)
    ? {
        rock: '🪨 Rock',
        scissors: '✂️ Scissors',
        paper: '📄 Paper',
      }
    : {
        rock: '🪨 ကျောက်တုံး',
        scissors: '✂️ ကတ်ကြေး',
        paper: '📄 စက္ကူ',
      };
}

// ======================================
// WINNER CALCULATION
// ======================================

function getWinner(p1, p2, c1, c2) {
  if (!c1 && !c2) return null;
  if (!c1) return p2;
  if (!c2) return p1;
  if (c1 === c2) return null;

  const beats = {
    rock: 'scissors',
    scissors: 'paper',
    paper: 'rock',
  };

  return beats[c1] === c2 ? p1 : p2;
}

// ======================================
// EPHEMERAL RESPONSE
// ======================================

function privateReply(i, content) {
  return i.reply({
    content,
    flags: EPHEMERAL_FLAG,
  }).catch(err => {
    console.error(
      'RPS Interaction Reply:',
      err
    );
  });
}

// ======================================
// TRANSACTION ERROR
// ======================================

class TransferRejected extends Error {
  constructor() {
    super('RPS transfer rejected');
  }
}

// ======================================
// ATOMIC COIN TRANSFER
// ======================================

async function settleMatch(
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
      'Invalid RPS settlement'
    );
  }

  try {
    await User.db.transaction(
      async session => {

        // Deduct loser balance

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

        if (debit.matchedCount !== 1) {
          throw new TransferRejected();
        }

        // Credit winner balance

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

        if (credit.matchedCount !== 1) {
          throw new TransferRejected();
        }
      }
    );

    return true;

  } catch (err) {
    if (err instanceof TransferRejected) {
      return false;
    }

    throw err;
  }
}

// ======================================
// RPS COMMAND
// ======================================

module.exports = [
  {
    names: ['rps', 'duel'],

    async execute(message, args, user) {

      const p1 = message.author;

      const { opponent, betArg } =
        extractBetAndOpponent(
          message,
          args
        );

      // ==================================
      // VALIDATION
      // ==================================

      if (!opponent || opponent.bot) {
        return message.reply(
          L(
            user,
            '❌ စိန်ခေါ်မည့်သူကို Mention ခေါ်ပါ။ `Krps @User 1000`',
            '❌ Mention a player. `Krps @User 1000`'
          )
        );
      }

      const p2 = opponent;

      if (p1.id === p2.id) {
        return message.reply(
          L(
            user,
            '❌ ကိုယ့်ကိုယ်ကိုယ် စိန်ခေါ်၍ မရပါ။',
            '❌ You cannot challenge yourself.'
          )
        );
      }

      if (
        activeGambling.has(p1.id) ||
        activeGambling.has(p2.id)
      ) {
        return message.reply(
          L(
            user,
            '⏳ ကစားသမားတစ်ဦးသည် အခြားပွဲ ကစားနေပါသည်။',
            '⏳ One player is already in another game.'
          )
        );
      }

      const { bet, error } =
        validateBet(
          betArg,
          user.balance,

          L(
            user,
            'ဥပမာ - `Krps @User 1000`',
            'e.g. `Krps @User 1000`'
          ),

          user
        );

      if (error) {
        return message.reply(error);
      }

      const oppUser = await getUser(
        p2.id,
        p2.username
      );

      if (!isAuthorized(oppUser)) return message.reply(authorizationRequired(user));
      if (oppUser.isBanned) {
        return message.reply(
          L(
            user,
            '❌ ဤကစားသမားနှင့် ကစား၍မရပါ။',
            '❌ This player is unavailable.'
          )
        );
      }

      if (bet > getMaxBet(oppUser)) {
        return message.reply(L(user, '❌ ပြိုင်ဘက်၏ လောင်းကြေးကန့်သတ်ချက်ထက် ကျော်နေပါသည်။', '❌ Bet exceeds the opponent’s individual limit.'));
      }

      if (oppUser.balance < bet) {
        return message.reply(
          L(
            user,
            `❌ **${p2.username}** တွင် လက်ကျန်ငွေ မလုံလောက်ပါ။`,
            `❌ **${p2.username}** has insufficient balance.`
          )
        );
      }

      // ==================================
      // GAME LOCK
      // ==================================

      const token1 =
        activeGambling.acquire(p1.id);

      if (!token1) {
        return message.reply(
          L(
            user,
            '⏳ အခြားပွဲရှိနေပါသည်။',
            '⏳ Another game is active.'
          )
        );
      }

      let token2 = null;
      let phase = 'invite';

      let challengeMsg = null;
      let inviteCollector = null;
      let gameCollector = null;

      let editQueue = Promise.resolve();

      const choices = new Map();

      const labels =
        getRpsLabels(user);

      // ==================================
      // CLEANUP
      // ==================================

      function releaseLocks() {
        phase = 'done';

        activeGambling.release(
          p1.id,
          token1
        );

        if (token2) {
          activeGambling.release(
            p2.id,
            token2
          );

          token2 = null;
        }
      }

      // ==================================
      // SERIAL MESSAGE UPDATES
      // ==================================

      function editMessage(payload) {
        editQueue = editQueue
          .then(() =>
            challengeMsg.edit(payload)
          )
          .catch(err => {
            console.error(
              'RPS Message Edit:',
              err
            );
          });

        return editQueue;
      }

      function showResult(
        color,
        description
      ) {
        return editMessage({
          content: '',

          embeds: [
            new EmbedBuilder()
              .setColor(color)
              .setDescription(description),
          ],

          components: [],
        });
      }

      // ==================================
      // BUILD PLAY EMBED
      // ==================================

      function buildPlayEmbed() {
        const status = id =>
          choices.has(id)
            ? L(
                user,
                '✅ ရွေးချယ်ပြီး',
                '✅ Locked in'
              )
            : L(
                user,
                '⏳ စဉ်းစားနေဆဲ',
                '⏳ Choosing...'
              );

        return new EmbedBuilder()
          .setColor('#F39C12')
          .setTitle(
            `🪨✂️📄 ${p1.username} VS ${p2.username}`
          )
          .setDescription(
            L(
              user,

              `💰 လောင်းကြေး — **${bet.toLocaleString()} coins** စီ\n` +
              '၄၅ စက္ကန့်အတွင်း လျှို့ဝှက်စွာ ရွေးချယ်ပါ။',

              `💰 Bet — **${bet.toLocaleString()} coins** each\n` +
              'Choose your move secretly within 45 seconds.'
            )
          )
          .addFields(
            {
              name: p1.username,
              value: status(p1.id),
              inline: true,
            },
            {
              name: p2.username,
              value: status(p2.id),
              inline: true,
            }
          );
      }

      // ==================================
      // BUILD GAME BUTTONS
      // ==================================

      function buildPlayRow() {
        return new ActionRowBuilder()
          .addComponents(
            new ButtonBuilder()
              .setCustomId('rps_rock')
              .setLabel(labels.rock)
              .setStyle(
                ButtonStyle.Secondary
              ),

            new ButtonBuilder()
              .setCustomId('rps_scissors')
              .setLabel(labels.scissors)
              .setStyle(
                ButtonStyle.Secondary
              ),

            new ButtonBuilder()
              .setCustomId('rps_paper')
              .setLabel(labels.paper)
              .setStyle(
                ButtonStyle.Secondary
              ),

            new ButtonBuilder()
              .setCustomId('rps_info')
              .setEmoji('ℹ️')
              .setStyle(
                ButtonStyle.Primary
              )
          );
      }

      // ==================================
      // FINISH GAME
      // ==================================

      async function finishGame(reason) {

        if (phase !== 'playing') {
          return;
        }

        phase = 'settling';

        try {
          const c1 =
            choices.get(p1.id);

          const c2 =
            choices.get(p2.id);

          if (
            !['time', 'finished']
              .includes(reason)
          ) {
            await showResult(
              '#95A5A6',

              L(
                user,
                '⚠️ ပွဲပျက်ပြယ်သွားပါပြီ။ Coins ဖြတ်ယူထားခြင်း မရှိပါ။',
                '⚠️ Match cancelled. No coins deducted.'
              )
            );

            return;
          }

          const winnerId = getWinner(
            p1.id,
            p2.id,
            c1,
            c2
          );

          let color = '#95A5A6';
          let description;

          // ==============================
          // DRAW OR NO CHOICES
          // ==============================

          if (!winnerId) {
            description = !c1 && !c2
              ? L(
                  user,
                  '⏳ နှစ်ဖက်လုံး အချိန်မီ မရွေးချယ်ခဲ့ပါ။ Coins မဆုံးရှုံးပါ။',
                  '⏳ Neither player chose. No coins lost.'
                )
              : L(
                  user,
                  '🤝 သရေကျပါတယ်။ Coins မဆုံးရှုံးပါ။',
                  '🤝 Draw! No coins lost.'
                );

          } else {

            // ============================
            // WINNER / LOSER
            // ============================

            const winner =
              winnerId === p1.id
                ? p1
                : p2;

            const loser =
              winnerId === p1.id
                ? p2
                : p1;

            // ============================
            // ATOMIC SETTLEMENT
            // ============================

            const settled =
              await settleMatch(
                winner.id,
                loser.id,
                bet
              );

            if (!settled) {
              await showResult(
                '#E67E22',

                L(
                  user,
                  '⚠️ လက်ကျန်ငွေ သို့မဟုတ် ကစားသမားအခြေအနေ ပြောင်းလဲသွားသဖြင့် ပွဲပျက်ပြယ်ပါသည်။ Coins မလွှဲပါ။',
                  '⚠️ Match cancelled because a player is no longer eligible. No coins transferred.'
                )
              );

              return;
            }

            color = '#2ECC71';

            const timeoutText =
              !c1 || !c2
                ? L(
                    user,
                    '⏳ ပြိုင်ဘက် အချိန်ကျော်သွားပါသည်။\n',
                    '⏳ Opponent timed out.\n'
                  )
                : '';

            description =
              timeoutText +

              L(
                user,

                `🏆 **${winner.username}** အနိုင်ရရှိပါပြီ!\n\n` +
                `💰 အမြတ်: **+${bet.toLocaleString()} coins**\n` +
                `💸 ${loser.username}: **-${bet.toLocaleString()} coins**`,

                `🏆 **${winner.username}** wins!\n\n` +
                `💰 Profit: **+${bet.toLocaleString()} coins**\n` +
                `💸 ${loser.username}: **-${bet.toLocaleString()} coins**`
              );
          }

          // ==============================
          // FINAL RESULT EMBED
          // ==============================

          const none = L(
            user,
            '❌ မရွေးချယ်ခဲ့ပါ',
            '❌ No pick'
          );

          const resultEmbed =
            new EmbedBuilder()
              .setColor(color)
              .setTitle(
                L(
                  user,
                  '🪨✂️📄 ပွဲရလဒ်',
                  '🪨✂️📄 Match Result'
                )
              )
              .setDescription(description)
              .addFields(
                {
                  name: p1.username,
                  value: c1
                    ? labels[c1]
                    : none,

                  inline: true,
                },
                {
                  name: p2.username,
                  value: c2
                    ? labels[c2]
                    : none,

                  inline: true,
                }
              );

          await editMessage({
            content: '',
            embeds: [resultEmbed],
            components: [],
          });

        } catch (err) {
          legacyDrain.uncertain();
          console.error(
            'RPS Settlement Error:',
            err
          );

          await showResult(
            '#E67E22',

            L(
              user,
              '⚠️ ပွဲရလဒ် အတည်မပြုနိုင်သေးပါ။ နောက်ထပ်မကစားမီ လက်ကျန်ငွေ စစ်ဆေးပါ။',
              '⚠️ Settlement not confirmed. Check balances before playing again.'
            )
          );

        } finally {
          releaseLocks();
        }
      }

      // ==================================
      // MOVE INTERACTIONS
      // ==================================

      function handleMove(i) {

        if (phase !== 'playing') {
          return i.deferUpdate()
            .catch(() => {});
        }

        // ================================
        // FAIR PLAY INFO
        // ================================

        if (i.customId === 'rps_info') {
          return privateReply(
            i,

            L(
              i.user.id,

              'ℹ️ **ကစားနည်း**\n' +
              '🪨 ကျောက်တုံး > ✂️ ကတ်ကြေး\n' +
              '✂️ ကတ်ကြေး > 📄 စက္ကူ\n' +
              '📄 စက္ကူ > 🪨 ကျောက်တုံး\n\n' +
              'ရွေးချယ်မှုများကို ပွဲပြီးမှ ပြသပါမည်။',

              'ℹ️ **Game Rules**\n' +
              '🪨 Rock beats ✂️ Scissors\n' +
              '✂️ Scissors beats 📄 Paper\n' +
              '📄 Paper beats 🪨 Rock\n\n' +
              'Choices remain hidden until the game ends.'
            )
          );
        }

        // ================================
        // PLAYER VALIDATION
        // ================================

        if (
          i.user.id !== p1.id &&
          i.user.id !== p2.id
        ) {
          return privateReply(
            i,

            L(
              i.user.id,
              '❌ သင့်ပွဲမဟုတ်ပါ။',
              '❌ This is not your game.'
            )
          );
        }

        const move =
          i.customId.replace(
            /^rps_/,
            ''
          );

        if (!MOVES.includes(move)) {
          return i.deferUpdate()
            .catch(() => {});
        }

        // ================================
        // DOUBLE PICK PROTECTION
        // ================================

        if (choices.has(i.user.id)) {
          return privateReply(
            i,

            L(
              i.user.id,
              '✅ ရွေးချယ်ပြီးသား ဖြစ်ပါတယ်။',
              '✅ You already picked.'
            )
          );
        }

        // Save choice before any await

        choices.set(
          i.user.id,
          move
        );

        const personalLabels =
          getRpsLabels(i.user.id);

        void privateReply(
          i,

          L(
            i.user.id,

            `✅ **${personalLabels[move]}** ရွေးချယ်လိုက်ပါပြီ။`,

            `✅ You picked **${personalLabels[move]}**.`
          )
        );

        // ================================
        // BOTH PLAYERS READY
        // ================================

        if (
          choices.has(p1.id) &&
          choices.has(p2.id)
        ) {
          gameCollector.stop(
            'finished'
          );

          return;
        }

        void editMessage({
          embeds: [
            buildPlayEmbed(),
          ],

          components: [
            buildPlayRow(),
          ],
        });
      }

      // ==================================
      // ACCEPT CHALLENGE
      // ==================================

      async function acceptChallenge(i) {

        if (phase !== 'invite') {
          return;
        }

        if (
          processingUsers.has(p2.id) ||
          activeGambling.has(p2.id)
        ) {
          return privateReply(
            i,

            L(
              i.user.id,
              '⏳ အခြားလုပ်ဆောင်ချက် ရှိနေပါသည်။',
              '⏳ Finish your other action first.'
            )
          );
        }

        token2 =
          activeGambling.acquire(p2.id);

        if (!token2) {
          return privateReply(
            i,

            L(
              i.user.id,
              '⏳ အခြားပွဲရှိနေပါသည်။',
              '⏳ Another game is active.'
            )
          );
        }

        phase = 'starting';

        inviteCollector.stop(
          'accepted'
        );

        try {
          // Acknowledge interaction first

          await i.deferUpdate();

          const [freshP1, freshP2] =
            await Promise.all([
              User.findOne({
                userId: p1.id,
              }).lean(),

              User.findOne({
                userId: p2.id,
              }).lean(),
            ]);

          if (
            !freshP1 ||
            !freshP2 ||
            freshP1.isBanned ||
            freshP2.isBanned ||
            freshP1.balance < bet ||
            freshP2.balance < bet ||
            bet > getMaxBet(freshP1) ||
            bet > getMaxBet(freshP2)
          ) {
            await showResult(
              '#E74C3C',

              L(
                user,
                '❌ ကစားသမားတစ်ဦးတွင် လက်ကျန်ငွေ မလုံလောက်ခြင်း သို့မဟုတ် ကစားခွင့်မရှိခြင်းကြောင့် ပွဲပျက်ပြယ်ပါသည်။',
                '❌ Match cancelled. A player is not eligible or has insufficient balance.'
              )
            );

            releaseLocks();
            return;
          }

          // ==============================
          // START GAME COLLECTOR
          // ==============================

          gameCollector =
            legacyDrain.createCollector(challengeMsg, {
                time: GAME_TIMEOUT,
              });

          legacyDrain.on(gameCollector, 'collect',
            handleMove
          );

          legacyDrain.on(gameCollector, 'end',
            (_, reason) => {
              return finishGame(reason);
            }
          );

          phase = 'playing';

          // Enable game buttons

          await challengeMsg.edit({
            content: '',

            embeds: [
              buildPlayEmbed(),
            ],

            components: [
              buildPlayRow(),
            ],
          });

        } catch (err) {
          console.error(
            'RPS Start Error:',
            err
          );

          if (
            phase === 'playing' &&
            gameCollector &&
            !gameCollector.ended
          ) {
            gameCollector.stop(
              'cancelled'
            );

            return;
          }

          if (phase === 'starting') {
            await showResult(
              '#E74C3C',

              L(
                user,
                '⚠️ ပွဲစတင်၍မရပါ။ Coins ဖြတ်ယူထားခြင်း မရှိပါ။',
                '⚠️ Could not start. No coins deducted.'
              )
            );

            releaseLocks();
          }
        }
      }

      // ==================================
      // CREATE CHALLENGE INVITATION
      // ==================================

      try {

        const inviteEmbed =
          new EmbedBuilder()
            .setColor('#9B59B6')
            .setTitle(
              L(
                user,

                '🪨✂️📄 ကျောက်တုံး ကတ်ကြေး စက္ကူ',

                '🪨✂️📄 Rock Paper Scissors'
              )
            )
            .setDescription(
              L(
                user,

                `**${p1.username}** က **${p2.username}** ကို စိန်ခေါ်လိုက်ပါပြီ!\n\n` +
                `💰 လောင်းကြေး — **${bet.toLocaleString()} coins** စီ\n` +
                '⏳ စက္ကန့် ၃၀ အတွင်း လက်ခံပါ။',

                `**${p1.username}** challenged **${p2.username}**!\n\n` +
                `💰 Bet — **${bet.toLocaleString()} coins** each\n` +
                '⏳ Accept within 30 seconds.'
              )
            );

        const inviteRow =
          new ActionRowBuilder()
            .addComponents(
              new ButtonBuilder()
                .setCustomId(
                  'rps_accept'
                )
                .setLabel(
                  '⚔️ Accept'
                )
                .setStyle(
                  ButtonStyle.Success
                ),

              new ButtonBuilder()
                .setCustomId(
                  'rps_reject'
                )
                .setLabel(
                  '❌ Reject'
                )
                .setStyle(
                  ButtonStyle.Danger
                )
            );

        challengeMsg =
          await message.reply({
            content: `<@${p2.id}>`,

            embeds: [
              inviteEmbed,
            ],

            components: [
              inviteRow,
            ],
          });

        inviteCollector =
          legacyDrain.createCollector(challengeMsg, {
              time: INVITE_TIMEOUT,
            });

        // ==================================
        // INVITATION BUTTONS
        // ==================================

        legacyDrain.on(inviteCollector, 'collect',
          async i => {

            if (phase !== 'invite') {
              return i.deferUpdate()
                .catch(() => {});
            }

            if (
              i.customId === 'rps_reject'
            ) {
              if (
                i.user.id !== p1.id &&
                i.user.id !== p2.id
              ) {
                return privateReply(
                  i,

                  L(
                    i.user.id,
                    '❌ သင့်စိန်ခေါ်မှု မဟုတ်ပါ။',
                    '❌ Not your challenge.'
                  )
                );
              }

              phase = 'cancelled';

              inviteCollector.stop(
                'rejected'
              );

              try {
                await i.deferUpdate()
                  .catch(() => {});

                await showResult(
                  '#E74C3C',

                  L(
                    user,
                    '❌ စိန်ခေါ်မှု ပယ်ဖျက်ပြီးပါပြီ။',
                    '❌ Challenge cancelled.'
                  )
                );

              } finally {
                releaseLocks();
              }

              return;
            }

            if (
              i.customId !== 'rps_accept'
            ) {
              return i.deferUpdate()
                .catch(() => {});
            }

            if (i.user.id !== p2.id) {
              return privateReply(
                i,

                L(
                  i.user.id,
                  '❌ သင့်ကို စိန်ခေါ်ထားခြင်း မဟုတ်ပါ။',
                  '❌ This challenge is not for you.'
                )
              );
            }

            await acceptChallenge(i);
          }
        );

        // ==================================
        // INVITATION TIMEOUT
        // ==================================

        legacyDrain.on(inviteCollector, 'end',
          async () => {

            if (phase !== 'invite') {
              return;
            }

            phase = 'cancelled';

            try {
              await showResult(
                '#95A5A6',

                L(
                  user,
                  '⏳ စိန်ခေါ်မှု သက်တမ်းကုန်ဆုံးသွားပါပြီ။',
                  '⏳ Challenge expired.'
                )
              );

            } finally {
              releaseLocks();
            }
          }
        );

      } catch (err) {
        console.error(
          'RPS Challenge Error:',
          err
        );

        releaseLocks();

        return message.reply(
          L(
            user,
            '⚠️ စိန်ခေါ်မှု မစတင်နိုင်ပါ။',
            '⚠️ Could not start the challenge.'
          )
        ).catch(() => {});
      }
    },
  },
];