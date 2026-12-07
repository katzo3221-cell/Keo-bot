const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');

const { randomInt } = require('node:crypto');

const { User } = require('../../models/User');

const {
  activeGambling,
  validateBet,
} = require('../../utils/gamblingState');

const { isOwner } = require('../../utils/helpers');
const { L } = require('../../utils/i18n');

const EPHEMERAL_FLAG = MessageFlags?.Ephemeral ?? 64;

const IDLE_TIMEOUT = 60 * 1000;
const GAME_TIMEOUT = 5 * 60 * 1000;

// ======================================
// DATABASE RETRY
// ======================================

async function dbRetry(fn) {
  let lastError;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;

      if (attempt < 2) {
        await new Promise(resolve =>
          setTimeout(resolve, 250 * (attempt + 1))
        );
      }
    }
  }

  throw lastError;
}

// ======================================
// MINES DATABASE STATE
// ======================================

async function readState(uid) {
  const doc = await dbRetry(() =>
    User.findOne({ userId: uid })
      .select('minesRound lastMinesSettlement')
      .lean()
  );

  if (!doc) {
    throw new Error('Mines user not found');
  }

  return {
    round: doc.minesRound || null,
    last: doc.lastMinesSettlement || null,
  };
}

// ======================================
// RESERVE BET
// ======================================

async function reserveRound(uid, roundId, bet) {
  const result = await dbRetry(() =>
    User.updateOne(
      {
        userId: uid,
        balance: { $gte: bet },
        minesRound: null,
        'lastMinesSettlement.id': {
          $ne: roundId,
        },
      },
      {
        $inc: {
          balance: -bet,
        },
        $set: {
          minesRound: {
            id: roundId,
            payout: bet,
          },
        },
      }
    )
  );

  if (result.matchedCount === 1) {
    return true;
  }

  const state = await readState(uid);

  return state.round?.id === roundId;
}

// ======================================
// SAVE PAYOUT
// ======================================

async function savePayout(uid, roundId, payout) {
  if (
    !Number.isSafeInteger(payout) ||
    payout < 0
  ) {
    throw new Error('Invalid Mines payout');
  }

  const result = await dbRetry(() =>
    User.updateOne(
      {
        userId: uid,
        'minesRound.id': roundId,
      },
      {
        $set: {
          'minesRound.payout': payout,
        },
      }
    )
  );

  if (result.matchedCount !== 1) {
    throw new Error('Mines round not found');
  }
}

// ======================================
// ATOMIC SETTLEMENT
// ======================================

async function settleRound(uid, round) {
  if (
    !round ||
    !Number.isSafeInteger(round.payout) ||
    round.payout < 0
  ) {
    throw new Error('Invalid Mines round');
  }

  const result = await dbRetry(() =>
    User.updateOne(
      {
        userId: uid,
        'minesRound.id': round.id,
        'minesRound.payout': round.payout,
      },
      {
        $inc: {
          balance: round.payout,
        },
        $set: {
          minesRound: null,
          lastMinesSettlement: {
            id: round.id,
            payout: round.payout,
          },
        },
      }
    )
  );

  if (result.matchedCount === 1) {
    return round.payout;
  }

  // Database response ပျောက်သွားသော်လည်း
  // ဆုကြေးပေးပြီးသား ဟုတ်မဟုတ် စစ်ဆေးခြင်း

  const state = await readState(uid);

  if (
    state.last?.id === round.id &&
    state.last?.payout === round.payout
  ) {
    return state.last.payout;
  }

  throw new Error('Mines settlement not confirmed');
}

// ======================================
// MULTIPLIER CALCULATION
// ======================================

function calcMinesMultiplier(
  revealedCount,
  bombsCount,
  totalCells = 16
) {
  if (revealedCount <= 0) return 1;

  if (
    revealedCount >
    totalCells - bombsCount
  ) {
    return 0;
  }

  let prob = 1;

  for (let i = 0; i < revealedCount; i++) {
    prob *=
      (totalCells - bombsCount - i) /
      (totalCells - i);
  }

  return Math.max(
    1.05,
    Math.round((0.96 / prob) * 100) / 100
  );
}

// ======================================
// OWNER MINES MAP
// ======================================

function buildOwnerMineMap(
  gridSize,
  bombs,
  opened
) {
  const hasItem = (col, idx) =>
    col instanceof Set
      ? col.has(idx)
      : Array.isArray(col) &&
        col.includes(idx);

  const rows = [];

  for (let r = 0; r < gridSize; r++) {
    const cols = [];

    for (let c = 0; c < gridSize; c++) {
      const idx = r * gridSize + c;

      if (hasItem(bombs, idx)) {
        cols.push('💣');

      } else if (hasItem(opened, idx)) {
        cols.push('✅');

      } else {
        cols.push('💎');
      }
    }

    rows.push(cols.join(' '));
  }

  return rows.join('\n');
}

// ======================================
// MINES COMMAND
// ======================================

module.exports = [
  {
    names: ['mines', 'mine'],

    async execute(
      message,
      args,
      user,
      commandName
    ) {
      const uid = message.author.id;

      // Active game protection

      if (activeGambling.has(uid)) {
        return message.reply(
          L(
            user,
            '💣 သင်သည် လောင်းကစားပွဲတစ်ခု ကစားနေဆဲ ဖြစ်ပါတယ်! အရင်ပွဲ ပြီးအောင် ဆော့ပါ။',
            '💣 You already have an active gambling game! Finish it first.'
          )
        );
      }

      // ======================================
      // RECOVER UNSETTLED COINS
      // ======================================

      if (
        String(args[0] || '').toLowerCase() ===
        'recover'
      ) {
        activeGambling.add(uid, Infinity);

        try {
          const state = await readState(uid);

          if (!state.round) {
            return await message.reply(
              L(
                user,
                '✅ ပြန်လည်ရယူရန် Coins မရှိပါ။',
                '✅ No pending Mines payout.'
              )
            );
          }

          const payout = await settleRound(
            uid,
            state.round
          );

          return await message.reply(
            L(
              user,
              `✅ **${payout.toLocaleString()} coins** ငွေပေးချေမှု ပြီးဆုံးပါပြီ။`,
              `✅ Settlement completed: **${payout.toLocaleString()} coins**.`
            )
          );

        } catch (err) {
          console.error(
            'Mines Recovery Error:',
            err
          );

          return await message.reply(
            L(
              user,
              '⚠️ ငွေပေးချေမှု အတည်မပြုနိုင်သေးပါ။ `kmines recover` ပြန်ရိုက်ပါ။',
              '⚠️ Settlement not confirmed. Retry `kmines recover`.'
            )
          ).catch(() => {});

        } finally {
          activeGambling.delete(uid);
        }
      }

      // ======================================
      // GAME SETTINGS
      // ======================================

      const isSmallGrid =
        commandName === 'mine';

      const gridSize =
        isSmallGrid ? 3 : 4;

      const totalCells =
        gridSize * gridSize;

      const defaultBombs =
        isSmallGrid ? 3 : 4;

      const maxBombs =
        isSmallGrid ? 6 : 11;

      const cmdLabel =
        isSmallGrid ? 'Kmine' : 'Kmines';

      const { bet, error } = validateBet(
        args[0],
        user.balance,
        L(
          user,
          `ဥပမာ - \`${cmdLabel} 1000\` သို့မဟုတ် \`${cmdLabel} 1000 ${defaultBombs}\``,
          `e.g. \`${cmdLabel} 1000\` or \`${cmdLabel} 1000 ${defaultBombs}\``
        ),
        user
      );

      if (error) {
        return message.reply(error);
      }

      let bombsCount = defaultBombs;

      // ======================================
      // BOMB VALIDATION
      // ======================================

      if (args[1] !== undefined) {
        const rawBombs = String(args[1]);

        const parsedBombs = /^\d+$/.test(rawBombs)
          ? Number(rawBombs)
          : NaN;

        if (
          !Number.isInteger(parsedBombs) ||
          parsedBombs < 1 ||
          parsedBombs > maxBombs
        ) {
          return message.reply(
            L(
              user,
              `❌ **${gridSize}×${gridSize}** အတွက် ဗုံးအရေအတွက်ကို **၁ လုံးမှ ${maxBombs} လုံး** အတွင်းသာ ထည့်ပေးပါ!`,
              `❌ For **${gridSize}×${gridSize}**, choose between **1 and ${maxBombs} bombs**!`
            )
          );
        }

        bombsCount = parsedBombs;
      }

      // ======================================
      // GAME STATE
      // ======================================

      const roundId = message.id;

      let gameMsg = null;
      let handedOff = false;

      activeGambling.add(uid, Infinity);

      try {
        const reserved = await reserveRound(
          uid,
          roundId,
          bet
        );

        if (!reserved) {
          const state = await readState(uid);

          return await message.reply(
            state.round
              ? L(
                  user,
                  '⚠️ မပြီးဆုံးသေးသော Mines ပွဲရှိပါသည်။ `kmines recover` ရိုက်ပါ။',
                  '⚠️ An unsettled Mines round exists. Use `kmines recover`.'
                )
              : L(
                  user,
                  '❌ လက်ကျန်ငွေ မလုံလောက်တော့ပါ!',
                  '❌ Insufficient balance!'
                )
          );
        }

        // ======================================
        // RANDOM BOMBS
        // ======================================

        const bombIndices = new Set();

        while (
          bombIndices.size < bombsCount
        ) {
          bombIndices.add(
            randomInt(totalCells)
          );
        }

        const revealed = new Set();

        const safeTotal =
          totalCells - bombsCount;

        let bombHit = -1;

        // ======================================
        // BUILD GAME BOARD
        // ======================================

        const buildBoardRows = (
          gameOver = false,
          explodedIdx = -1
        ) => {
          const rows = [];

          for (
            let r = 0;
            r < gridSize;
            r++
          ) {
            const row =
              new ActionRowBuilder();

            for (
              let c = 0;
              c < gridSize;
              c++
            ) {
              const idx =
                r * gridSize + c;

              const isBomb =
                bombIndices.has(idx);

              const isOpen =
                revealed.has(idx);

              let emoji = '⬜';

              let style =
                ButtonStyle.Secondary;

              if (gameOver) {
                if (idx === explodedIdx) {
                  emoji = '💥';
                  style = ButtonStyle.Danger;

                } else if (isBomb) {
                  emoji = '💣';
                  style = ButtonStyle.Danger;

                } else if (isOpen) {
                  emoji = '💎';
                  style = ButtonStyle.Success;

                } else {
                  emoji = '🔹';
                  style = ButtonStyle.Secondary;
                }

              } else if (isOpen) {
                emoji = '💎';
                style = ButtonStyle.Success;
              }

              row.addComponents(
                new ButtonBuilder()
                  .setCustomId(`mine_${idx}`)
                  .setEmoji(emoji)
                  .setStyle(style)
                  .setDisabled(
                    gameOver || isOpen
                  )
              );
            }

            rows.push(row);
          }

          const mult =
            calcMinesMultiplier(
              revealed.size,
              bombsCount,
              totalCells
            );

          const cashoutAmount =
            Math.floor(bet * mult);

          const controlRow =
            new ActionRowBuilder()
              .addComponents(
                new ButtonBuilder()
                  .setCustomId('mine_cashout')
                  .setLabel(
                    revealed.size > 0
                      ? L(
                          user,
                          `💰 ငွေသိမ်း (${cashoutAmount.toLocaleString()} • ${mult}x)`,
                          `💰 Cashout (${cashoutAmount.toLocaleString()} • ${mult}x)`
                        )
                      : L(
                          user,
                          '💰 ငွေသိမ်းမည် (၁ ကွက်ဖွင့်ပါ)',
                          '💰 Cashout (Open 1 tile)'
                        )
                  )
                  .setStyle(
                    ButtonStyle.Primary
                  )
                  .setDisabled(
                    gameOver ||
                    revealed.size === 0
                  ),

                new ButtonBuilder()
                  .setCustomId('mine_info')
                  .setEmoji('ℹ️')
                  .setStyle(
                    ButtonStyle.Secondary
                  )
                  .setDisabled(gameOver)
              );

          rows.push(controlRow);

          return rows;
        };

        // ======================================
        // BUILD EMBED
        // ======================================

        const buildEmbed = (
          statusText,
          color = '#3498DB'
        ) => {
          const mult =
            calcMinesMultiplier(
              revealed.size,
              bombsCount,
              totalCells
            );

          const nextMult =
            calcMinesMultiplier(
              revealed.size + 1,
              bombsCount,
              totalCells
            );

          const nextText =
            nextMult > 0
              ? L(
                  user,
                  ` *(နောက် ၁ ကွက်: ${nextMult}x)*`,
                  ` *(Next: ${nextMult}x)*`
                )
              : ' *(MAX)*';

          return new EmbedBuilder()
            .setColor(color)
            .setTitle(
              L(
                user,
                `💎 ${message.author.username} ၏ Mines ${gridSize}×${gridSize} (💣 ဗုံး ${bombsCount} လုံး)`,
                `💎 ${message.author.username}'s Mines ${gridSize}×${gridSize} (💣 ${bombsCount} Bombs)`
              )
            )
            .setDescription(statusText)
            .addFields(
              {
                name: L(
                  user,
                  '💰 လောင်းကြေး',
                  '💰 Bet'
                ),
                value:
                  `**${bet.toLocaleString()} coins**`,
                inline: true,
              },
              {
                name: L(
                  user,
                  '💎 ဖွင့်ပြီး',
                  '💎 Opened'
                ),
                value:
                  `**${revealed.size} / ${safeTotal}**`,
                inline: true,
              },
              {
                name: L(
                  user,
                  '📈 လက်ရှိအဆ',
                  '📈 Multiplier'
                ),
                value:
                  `**${mult}x**${nextText}`,
                inline: true,
              }
            );
        };

        // ======================================
        // SEND GAME MESSAGE
        // ======================================

        gameMsg = await message.reply({
          embeds: [
            buildEmbed(
              L(
                user,
                'ဗုံး 💣 မထိအောင် စိန်တုံး 💎 များကို ဖွင့်ပါ! အနည်းဆုံး တစ်ကွက်ဖွင့်ပြီး ငွေသိမ်းနိုင်ပါတယ်။',
                'Open tiles to find gems 💎 and avoid bombs 💣! Open at least one tile before cashing out.'
              )
            ),
          ],
          components: buildBoardRows(false),
        });

        // ======================================
        // INTERACTION COLLECTOR
        // ======================================

        const collector =
          gameMsg.createMessageComponentCollector({
            idle: IDLE_TIMEOUT,
            time: GAME_TIMEOUT,
          });

        let closing = false;
        let busy = false;

        let task = Promise.resolve();

        const privateReply = (
          interaction,
          content
        ) =>
          interaction.reply({
            content,
            flags: EPHEMERAL_FLAG,
          }).catch(err => {
            console.error(
              'Mines Private Reply:',
              err
            );
          });

        const stopGame = reason => {
          closing = true;

          if (!collector.ended) {
            collector.stop(reason);
          }
        };

        // ======================================
        // BUTTON HANDLER
        // ======================================

        collector.on('collect', interaction => {
          const i = interaction;

          // ======================================
          // INFO BUTTON
          // ======================================

          if (i.customId === 'mine_info') {
            if (isOwner(i.user.id)) {
              const mapText =
                buildOwnerMineMap(
                  gridSize,
                  bombIndices,
                  revealed
                );

              void privateReply(
                i,
                `👁️ **Mines Map (${gridSize}×${gridSize} • 💣 ${bombsCount})**\n` +
                `${mapText}\n\n` +
                L(
                  i.user.id,
                  '*(💣 ဗုံး • 💎 စိန် • ✅ ဖွင့်ပြီး)*',
                  '*(💣 Bomb • 💎 Gem • ✅ Opened)*'
                )
              );

              return;
            }

            void privateReply(
              i,
              L(
                i.user.id,
                `ℹ️ **Mines ${gridSize}×${gridSize} ကစားနည်း**\n` +
                '• ဗုံး 💣 မထိအောင် အကွက်များ ဖွင့်ပါ။\n' +
                '• စိန်များများ ဖွင့်နိုင်လေ Multiplier မြင့်လေ ဖြစ်ပါတယ်။\n' +
                '• အနည်းဆုံး တစ်ကွက်ဖွင့်ပြီး ငွေသိမ်းနိုင်ပါတယ်။',

                `ℹ️ **How to Play Mines ${gridSize}×${gridSize}**\n` +
                '• Open tiles and avoid bombs 💣.\n' +
                '• Each gem increases the multiplier.\n' +
                '• Open at least one tile before cashing out.'
              )
            );

            return;
          }

          // ======================================
          // AUTHORIZATION
          // ======================================

          if (i.user.id !== uid) {
            void privateReply(
              i,
              L(
                i.user.id,
                '❌ ဒါက သင့်ရဲ့ Mines ပွဲမဟုတ်ပါဘူး!',
                '❌ This is not your Mines game!'
              )
            );

            return;
          }

          // ======================================
          // DOUBLE CLICK PROTECTION
          // ======================================

          if (closing || busy) {
            void privateReply(
              i,
              L(
                user,
                '⏳ ခဏစောင့်ပါ။ လုပ်ဆောင်နေဆဲ ဖြစ်ပါတယ်။',
                '⏳ Please wait. Processing your action.'
              )
            );

            return;
          }

          const isCashout =
            i.customId === 'mine_cashout';

          if (
            isCashout &&
            revealed.size === 0
          ) {
            void privateReply(
              i,
              L(
                user,
                '❌ အနည်းဆုံး စိန် ၁ ကွက် အရင်ဖွင့်ပါ!',
                '❌ Open at least 1 gem first!'
              )
            );

            return;
          }

          // ======================================
          // TILE VALIDATION
          // ======================================

          let idx = -1;

          if (!isCashout) {
            const match =
              /^mine_(\d+)$/.exec(
                i.customId
              );

            if (!match) {
              void privateReply(
                i,
                L(
                  user,
                  '❌ မှားယွင်းသော ခလုတ်ဖြစ်ပါသည်။',
                  '❌ Invalid button.'
                )
              );

              return;
            }

            idx = Number(match[1]);

            if (
              !Number.isInteger(idx) ||
              idx < 0 ||
              idx >= totalCells ||
              revealed.has(idx)
            ) {
              void privateReply(
                i,
                L(
                  user,
                  '❌ ဤအကွက်ကို ဖွင့်၍မရပါ။',
                  '❌ This tile cannot be opened.'
                )
              );

              return;
            }
          }

          busy = true;

          // ======================================
          // PROCESS INTERACTION
          // ======================================

          task = (async () => {
            // Discord interaction ကို
            // Database မလုပ်မီ ACK ပြန်ပေးခြင်း

            try {
              await i.deferUpdate();

            } catch (err) {
              console.error(
                'Mines Interaction ACK:',
                err
              );

              return;
            }

            if (closing) return;

            // ======================================
            // CASHOUT
            // ======================================

            if (isCashout) {
              stopGame('cashout');
              return;
            }

            // ======================================
            // HIT BOMB
            // ======================================

            if (bombIndices.has(idx)) {
              await savePayout(
                uid,
                roundId,
                0
              );

              bombHit = idx;

              stopGame('bomb');

              return;
            }

            // ======================================
            // SAFE TILE
            // ======================================

            const nextCount =
              revealed.size + 1;

            const nextMult =
              calcMinesMultiplier(
                nextCount,
                bombsCount,
                totalCells
              );

            const payout =
              Math.floor(bet * nextMult);

            // ဆုကြေးကို Database မှာ
            // အရင်သိမ်းပြီးမှ အကွက်ဖွင့်မည်

            await savePayout(
              uid,
              roundId,
              payout
            );

            revealed.add(idx);

            // ======================================
            // MAX WIN
            // ======================================

            if (
              revealed.size >= safeTotal
            ) {
              stopGame('cleared');
              return;
            }

            // Timeout ဖြစ်နေပြီဆိုရင်
            // Board ကို ထပ်မပြင်တော့ပါ

            if (closing) return;

            // ======================================
            // UPDATE BOARD
            // ======================================

            await gameMsg.edit({
              embeds: [
                buildEmbed(
                  L(
                    user,
                    '✨ စိန်တုံး 💎 တွေ့ပါပြီ! ဆက်ဖွင့်မလား၊ ငွေသိမ်းမလား ရွေးချယ်ပါ။',
                    '✨ Gem 💎 found! Keep opening or cash out now.'
                  )
                ),
              ],
              components: buildBoardRows(false),
            });

          })().catch(err => {
            console.error(
              'Mines Collect Error:',
              err
            );

            stopGame('error');

          }).finally(() => {
            busy = false;
          });
        });

        // ======================================
        // GAME END / SETTLEMENT
        // ======================================

        collector.on(
          'end',
          async (_, reason) => {
            closing = true;

            try {
              // လုပ်ဆောင်နေဆဲ Interaction ကို
              // အရင်ပြီးဆုံးစေခြင်း

              await task;

              const state =
                await readState(uid);

              let payout;

              if (
                state.round?.id === roundId
              ) {
                payout = await settleRound(
                  uid,
                  state.round
                );

              } else if (
                state.last?.id === roundId
              ) {
                payout = state.last.payout;

              } else {
                throw new Error(
                  'Mines round state missing'
                );
              }

              const mult =
                calcMinesMultiplier(
                  revealed.size,
                  bombsCount,
                  totalCells
                );

              const profit = payout - bet;

              let status;
              let color;

              // ======================================
              // ERROR RECOVERY RESULT
              // ======================================

              if (reason === 'error') {
                status = L(
                  user,
                  `⚠️ ပွဲတွင် အမှားဖြစ်ပွားသဖြင့် နောက်ဆုံး သိမ်းထားသော **${payout.toLocaleString()} coins** ကို ပေးချေပြီး ပွဲပိတ်လိုက်ပါပြီ။`,
                  `⚠️ Round closed after an error. Settled the last saved payout of **${payout.toLocaleString()} coins**.`
                );

                await gameMsg.edit({
                  embeds: [
                    new EmbedBuilder()
                      .setColor('#E67E22')
                      .setDescription(status),
                  ],
                  components: [],
                }).catch(console.error);

                return;
              }

              // ======================================
              // BOMB RESULT
              // ======================================

              if (payout === 0) {
                status = L(
                  user,
                  `💥 **BOOM! ဗုံးထိသွားပါပြီ!**\n💸 **-${bet.toLocaleString()} coins** ဆုံးရှုံးသွားပါတယ်။`,
                  `💥 **BOOM! You hit a bomb!**\n💸 You lost **-${bet.toLocaleString()} coins**.`
                );

                color = '#E74C3C';

              // ======================================
              // MAX WIN RESULT
              // ======================================

              } else if (
                revealed.size >= safeTotal
              ) {
                status = L(
                  user,
                  `🔥 **စိန်တုံးအားလုံး ရှင်းလင်းနိုင်ပါပြီ! (${mult}x MAX WIN)**\n` +
                  `💰 စုစုပေါင်း **${payout.toLocaleString()} coins**\n` +
                  `📈 အမြတ်: **+${profit.toLocaleString()} coins**`,

                  `🔥 **Board Cleared! (${mult}x MAX WIN)**\n` +
                  `💰 Total payout: **${payout.toLocaleString()} coins**\n` +
                  `📈 Profit: **+${profit.toLocaleString()} coins**`
                );

                color = '#FFD700';

              // ======================================
              // CASHOUT RESULT
              // ======================================

              } else if (
                reason === 'cashout'
              ) {
                status = L(
                  user,
                  `🎉 **ငွေသိမ်းလိုက်ပါပြီ! (${mult}x)**\n` +
                  `💰 စုစုပေါင်း **${payout.toLocaleString()} coins**\n` +
                  `📈 အမြတ်: **+${profit.toLocaleString()} coins**`,

                  `🎉 **Cashed Out! (${mult}x)**\n` +
                  `💰 Total payout: **${payout.toLocaleString()} coins**\n` +
                  `📈 Profit: **+${profit.toLocaleString()} coins**`
                );

                color = '#2ECC71';

              // ======================================
              // TIMEOUT CASHOUT
              // ======================================

              } else if (
                revealed.size > 0
              ) {
                status = L(
                  user,
                  `⏳ အချိန်စေ့သွားသဖြင့် **${mult}x** ဖြင့် အလိုအလျောက် ငွေသိမ်းပေးလိုက်ပါပြီ!\n💰 **${payout.toLocaleString()} coins**`,

                  `⏳ Timed out—automatically cashed out at **${mult}x**!\n💰 **${payout.toLocaleString()} coins**`
                );

                color = '#2ECC71';

              // ======================================
              // TIMEOUT REFUND
              // ======================================

              } else {
                status = L(
                  user,
                  `⏳ ဘာမှမဖွင့်ဘဲ အချိန်စေ့သွားသဖြင့် လောင်းကြေး **${payout.toLocaleString()} coins** ပြန်အမ်းပေးလိုက်ပါပြီ။`,

                  `⏳ Timed out with no tiles opened. Refunded **${payout.toLocaleString()} coins**.`
                );

                color = '#95A5A6';
              }

              // ငွေပေးချေမှု အောင်မြင်ပြီးမှ
              // Final Embed ပြသမည်

              await gameMsg.edit({
                embeds: [
                  buildEmbed(
                    status,
                    color
                  ),
                ],
                components: buildBoardRows(
                  true,
                  payout === 0
                    ? bombHit
                    : -1
                ),
              }).catch(err => {
                console.error(
                  'Mines Final Edit:',
                  err
                );
              });

            } catch (err) {
              console.error(
                'Mines Settlement Error:',
                err
              );

              await gameMsg.edit({
                embeds: [
                  new EmbedBuilder()
                    .setColor('#E67E22')
                    .setDescription(
                      L(
                        user,
                        '⚠️ ငွေပေးချေမှု အတည်မပြုနိုင်သေးပါ။\n\n`kmines recover` ရိုက်ပြီး ပြန်လည်ရယူနိုင်ပါသည်။',

                        '⚠️ Settlement not confirmed.\n\nUse `kmines recover` to recover the pending payout.'
                      )
                    ),
                ],
                components: [],
              }).catch(() => {});

            } finally {
              // ပွဲပြီးဆုံးမှ Lock ဖြုတ်ခြင်း

              activeGambling.delete(uid);
            }
          }
        );

        handedOff = true;

      } catch (err) {
        // ======================================
        // GAME START FAILURE REFUND
        // ======================================

        console.error(
          'Mines Start Error:',
          err
        );

        if (gameMsg) {
          await gameMsg.edit({
            components: [],
          }).catch(() => {});
        }

        try {
          const state =
            await readState(uid);

          if (
            state.round?.id === roundId
          ) {
            await settleRound(
              uid,
              state.round
            );
          }

          await message.reply(
            L(
              user,
              '⚠️ ပွဲမစတင်နိုင်ပါ။ ဖြတ်ထားသော လောင်းကြေးရှိပါက ပြန်အမ်းပြီးပါပြီ။',

              '⚠️ Game could not start. Any reserved bet has been refunded.'
            )
          ).catch(() => {});

        } catch (refundError) {
          console.error(
            'Mines Refund Error:',
            refundError
          );

          await message.reply(
            L(
              user,
              '⚠️ လောင်းကြေးပြန်အမ်းမှု အတည်မပြုနိုင်သေးပါ။ `kmines recover` ရိုက်ပါ။',

              '⚠️ Refund not confirmed. Use `kmines recover`.'
            )
          ).catch(() => {});
        }

      } finally {
        if (!handedOff) {
          activeGambling.delete(uid);
        }
      }
    },
  },
];