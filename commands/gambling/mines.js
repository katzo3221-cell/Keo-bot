const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');
const { User } = require('../../models/User');
const { activeGambling, validateBet } = require('../../utils/gamblingState');
const { isOwner } = require('../../utils/helpers');
const { L } = require('../../utils/i18n');

const EPHEMERAL_FLAG = MessageFlags?.Ephemeral ?? 64;

function calcMinesMultiplier(revealedCount, bombsCount, totalCells = 16) {
  if (revealedCount <= 0) return 1;
  if (revealedCount > totalCells - bombsCount) return 0;
  let prob = 1;
  for (let i = 0; i < revealedCount; i++) {
    prob *= (totalCells - bombsCount - i) / (totalCells - i);
  }
  return Math.max(1.05, Math.round((0.96 / prob) * 100) / 100);
}

function buildOwnerMineMap(gridSize, bombs, opened) {
  const hasItem = (col, idx) => (col instanceof Set ? col.has(idx) : Array.isArray(col) && col.includes(idx));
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

module.exports = [
  // ဗုံးရှောင်ဂိမ်း (Kmines = 4x4 Default 4 | Kmine = 3x3 Default 3)
  {
    names: ['mines', 'mine'],
    async execute(message, args, user, commandName) {
      if (activeGambling.has(message.author.id)) {
        return message.reply(
          L(
            user,
            '💣 သင်သည် လောင်းကစားပွဲတစ်ခု ကစားနေဆဲ ဖြစ်ပါတယ်! အရင်ပွဲ ပြီးအောင် ဆော့ပါ။',
            '💣 You already have an active gambling game! Finish it first.'
          )
        );
      }

      const isSmallGrid = commandName === 'mine';
      const gridSize = isSmallGrid ? 3 : 4;
      const totalCells = gridSize * gridSize;
      const defaultBombs = isSmallGrid ? 3 : 4;
      const maxBombs = isSmallGrid ? 6 : 11;
      const cmdLabel = isSmallGrid ? 'Kmine' : 'Kmines';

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
      if (error) return message.reply(error);

      let bombsCount = defaultBombs;
      if (args[1] !== undefined) {
        const parsedBombs = parseInt(args[1], 10);
        if (isNaN(parsedBombs) || parsedBombs < 1 || parsedBombs > maxBombs) {
          return message.reply(
            L(
              user,
              `❌ **${gridSize}×${gridSize}** အတွက် ဗုံးအရေအတွက်ကို **၁ လုံးမှ ${maxBombs} လုံး** အတွင်းသာ ထည့်ပေးပါ! (ဥပမာ - \`${cmdLabel} 1000 ${defaultBombs}\`)`,
              `❌ For **${gridSize}×${gridSize}**, choose between **1 and ${maxBombs} bombs**! (e.g. \`${cmdLabel} 1000 ${defaultBombs}\`)`
            )
          );
        }
        bombsCount = parsedBombs;
      }

      activeGambling.add(message.author.id);

      try {
        const deducted = await User.findOneAndUpdate(
          { userId: message.author.id, balance: { $gte: bet } },
          { $inc: { balance: -bet } }
        );
        if (!deducted) {
          activeGambling.delete(message.author.id);
          return message.reply(
            L(user, '❌ လက်ကျန်ငွေ မလုံလောက်တော့ပါ!', '❌ Insufficient balance!')
          );
        }

        const bombIndices = new Set();
        while (bombIndices.size < bombsCount) {
          bombIndices.add(Math.floor(Math.random() * totalCells));
        }

        const revealed = new Set();
        const safeTotal = totalCells - bombsCount;

        const buildBoardRows = (gameOver = false, explodedIdx = -1) => {
          const rows = [];
          for (let r = 0; r < gridSize; r++) {
            const row = new ActionRowBuilder();
            for (let c = 0; c < gridSize; c++) {
              const idx = r * gridSize + c;
              const isBomb = bombIndices.has(idx);
              const isOpen = revealed.has(idx);

              let emoji = '⬜';
              let style = ButtonStyle.Secondary;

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
                  .setDisabled(gameOver || isOpen)
              );
            }
            rows.push(row);
          }

          const mult = calcMinesMultiplier(revealed.size, bombsCount, totalCells);
          const cashoutAmount = Math.floor(bet * mult);

          const controlRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId('mine_cashout')
              .setLabel(
                revealed.size > 0
                  ? L(
                      user,
                      `💰 ငွေသိမ်းမည် (${cashoutAmount.toLocaleString()} coins • ${mult}x)`,
                      `💰 Cashout (${cashoutAmount.toLocaleString()} coins • ${mult}x)`
                    )
                  : L(
                      user,
                      '💰 ငွေသိမ်းမည် (အနည်းဆုံး ၁ ကွက်ဖွင့်ပါ)',
                      '💰 Cashout (Open at least 1 tile)'
                    )
              )
              .setStyle(ButtonStyle.Primary)
              .setDisabled(gameOver || revealed.size === 0),
            new ButtonBuilder()
              .setCustomId('mine_info')
              .setEmoji('ℹ️')
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(gameOver)
          );
          rows.push(controlRow);
          return rows;
        };

        const buildEmbed = (statusText, color = '#3498DB') => {
          const mult = calcMinesMultiplier(revealed.size, bombsCount, totalCells);
          const nextMult = calcMinesMultiplier(revealed.size + 1, bombsCount, totalCells);
          const nextText =
            nextMult > 0
              ? L(user, ` *(နောက် ၁ ကွက်: ${nextMult}x)*`, ` *(Next: ${nextMult}x)*`)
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
              { name: L(user, '💰 လောင်းကြေး', '💰 Bet'), value: `**${bet.toLocaleString()} coins**`, inline: true },
              { name: L(user, '💎 ဖွင့်ပြီး', '💎 Opened'), value: `**${revealed.size} / ${safeTotal}**`, inline: true },
              { name: L(user, '📈 လက်ရှိအဆ', '📈 Multiplier'), value: `**${mult}x**${nextText}`, inline: true }
            );
        };

        const gameMsg = await message.reply({
          embeds: [
            buildEmbed(
              L(
                user,
                'ဗုံး 💣 မထိအောင် စိန်တုံး 💎 များကို ဖွင့်ပါ! ကြိုက်တဲ့အချိန် **ငွေသိမ်းမည်** နှိပ်နိုင်ပါတယ်။',
                'Open tiles to find gems 💎 and avoid bombs 💣! Press **Cashout** anytime.'
              )
            ),
          ],
          components: buildBoardRows(false),
        });

        const collector = gameMsg.createMessageComponentCollector({ idle: 60000 });
        let ended = false;

        collector.on('collect', async (i) => {
          try {
            if (i.customId === 'mine_info') {
              if (isOwner(i.user.id)) {
                const mapText = buildOwnerMineMap(gridSize, bombIndices, revealed);
                return i.reply({
                  content:
                    `👁️ **Mines Map (${gridSize}×${gridSize} • 💣 ${bombsCount})**\n` +
                    `${mapText}\n\n` +
                    L(i.user.id, '*(💣 ဗုံး • 💎 စိန် • ✅ ဖွင့်ပြီး)*', '*(💣 Bomb • 💎 Gem • ✅ Opened)*'),
                  flags: EPHEMERAL_FLAG,
                });
              }

              return i.reply({
                content: L(
                  i.user.id,
                  `ℹ️ **Mines ${gridSize}×${gridSize} ကစားနည်း**\n` +
                  `• ဗုံး (💣) မထိအောင် ⬜ အကွက်များကို ဖွင့်ပြီး စိန်တုံး (💎) များ ရှာပါ။\n` +
                  `• စိန်တုံးများများ ဖွင့်နိုင်လေ အဆ (Multiplier) ပိုမြင့်လေဖြစ်ပြီး ကြိုက်တဲ့အချိန် **💰 ငွေသိမ်းမည်** နှိပ်နိုင်ပါတယ်။`,
                  `ℹ️ **How to Play Mines ${gridSize}×${gridSize}**\n` +
                  `• Click ⬜ tiles to uncover gems (💎) while avoiding bombs (💣).\n` +
                  `• Each gem raises your multiplier—click **💰 Cashout** anytime to secure your payout.`
                ),
                flags: EPHEMERAL_FLAG,
              });
            }

            if (i.user.id !== message.author.id) {
              return i.reply({
                content: L(
                  i.user.id,
                  '❌ ဒါက သင့်ရဲ့ Mines ပွဲမဟုတ်ပါဘူး!',
                  '❌ This is not your Mines game!'
                ),
                flags: EPHEMERAL_FLAG,
              });
            }

            if (ended) {
              return i.deferUpdate().catch(() => {});
            }

            if (i.customId === 'mine_cashout') {
              if (revealed.size === 0) {
                return i.reply({
                  content: L(
                    i.user.id,
                    '❌ အနည်းဆုံး စိန် ၁ ကွက် အရင်ဖွင့်ပါ!',
                    '❌ Open at least 1 gem first!'
                  ),
                  flags: EPHEMERAL_FLAG,
                });
              }

              ended = true;
              const mult = calcMinesMultiplier(revealed.size, bombsCount, totalCells);
              const payout = Math.floor(bet * mult);
              const profit = payout - bet;

              const cashoutEmbed = buildEmbed(
                L(
                  user,
                  `🎉 **ငွေသိမ်းလိုက်ပါပြီ! (${mult}x)**\n💰 စုစုပေါင်း **${payout.toLocaleString()} coins** *(အမြတ်: +${profit.toLocaleString()} coins)* ရရှိပါတယ်!`,
                  `🎉 **Cashed Out! (${mult}x)**\n💰 Total payout: **${payout.toLocaleString()} coins** *(Profit: +${profit.toLocaleString()} coins)*!`
                ),
                '#2ECC71'
              );
              const finalRows = buildBoardRows(true);

              await Promise.all([
                User.updateOne({ userId: message.author.id }, { $inc: { balance: payout } }),
                i.update({ embeds: [cashoutEmbed], components: finalRows })
                  .catch(() => gameMsg.edit({ embeds: [cashoutEmbed], components: finalRows }).catch(() => {})),
              ]);
              collector.stop('cashout');
              return;
            }

            const idx = parseInt(i.customId.replace('mine_', ''), 10);
            if (isNaN(idx) || idx < 0 || idx >= totalCells || revealed.has(idx)) {
              return i.deferUpdate().catch(() => {});
            }

            if (bombIndices.has(idx)) {
              ended = true;
              const bombEmbed = buildEmbed(
                L(
                  user,
                  `💥 **BOOM! ဗုံးထိသွားပါပြီ!**\n💸 **-${bet.toLocaleString()} coins** ဆုံးရှုံးသွားပါတယ်။`,
                  `💥 **BOOM! You hit a bomb!**\n💸 You lost **-${bet.toLocaleString()} coins**.`
                ),
                '#E74C3C'
              );
              const finalRows = buildBoardRows(true, idx);

              await i.update({ embeds: [bombEmbed], components: finalRows })
                .catch(() => gameMsg.edit({ embeds: [bombEmbed], components: finalRows }).catch(() => {}));
              collector.stop('bomb');
              return;
            }

            revealed.add(idx);

            if (revealed.size >= safeTotal) {
              ended = true;
              const mult = calcMinesMultiplier(revealed.size, bombsCount, totalCells);
              const payout = Math.floor(bet * mult);
              const profit = payout - bet;

              const maxEmbed = buildEmbed(
                L(
                  user,
                  `🔥 **စိန်တုံးအားလုံး ရှင်းလင်းနိုင်ပါပြီ! (${mult}x MAX WIN)**\n💰 စုစုပေါင်း **${payout.toLocaleString()} coins** *(အမြတ်: +${profit.toLocaleString()} coins)* ရရှိပါတယ်!`,
                  `🔥 **Board Cleared! (${mult}x MAX WIN)**\n💰 Total payout: **${payout.toLocaleString()} coins** *(Profit: +${profit.toLocaleString()} coins)*!`
                ),
                '#FFD700'
              );
              const finalRows = buildBoardRows(true);

              await Promise.all([
                User.updateOne({ userId: message.author.id }, { $inc: { balance: payout } }),
                i.update({ embeds: [maxEmbed], components: finalRows })
                  .catch(() => gameMsg.edit({ embeds: [maxEmbed], components: finalRows }).catch(() => {})),
              ]);
              collector.stop('cleared');
              return;
            }

            const nextEmbed = buildEmbed(
              L(
                user,
                '✨ စိန်တုံး 💎 တွေ့ပါပြီ! ဆက်ဖွင့်မလား၊ ငွေသိမ်းမလား ရွေးချယ်ပါ။',
                '✨ Gem 💎 found! Keep opening or cash out now.'
              )
            );
            const nextRows = buildBoardRows(false);

            await i.update({ embeds: [nextEmbed], components: nextRows })
              .catch(() => gameMsg.edit({ embeds: [nextEmbed], components: nextRows }).catch(() => {}));
          } catch (err) {
            console.error('Mines Collect Error:', err);
          }
        });

        collector.on('end', async () => {
          try {
            if (ended) return;
            ended = true;

            if (revealed.size > 0) {
              const mult = calcMinesMultiplier(revealed.size, bombsCount, totalCells);
              const payout = Math.floor(bet * mult);
              await User.updateOne(
                { userId: message.author.id },
                { $inc: { balance: payout } }
              );

              await gameMsg.edit({
                embeds: [
                  buildEmbed(
                    L(
                      user,
                      `⏳ အချိန်စေ့သွားသဖြင့် **${mult}x** ဖြင့် အလိုအလျောက် ငွေသိမ်းပေးလိုက်ပါပြီ! (**${payout.toLocaleString()} coins**)`,
                      `⏳ Timed out—automatically cashed out at **${mult}x**! (**${payout.toLocaleString()} coins**)`
                    ),
                    '#2ECC71'
                  ),
                ],
                components: buildBoardRows(true),
              }).catch(() => {});
            } else {
              await User.updateOne(
                { userId: message.author.id },
                { $inc: { balance: bet } }
              );

              await gameMsg.edit({
                embeds: [
                  buildEmbed(
                    L(
                      user,
                      `⏳ ဘာမှမဖွင့်ဘဲ အချိန်စေ့သွားသဖြင့် လောင်းကြေး **${bet.toLocaleString()} coins** ပြန်အမ်းပေးလိုက်ပါပြီ။`,
                      `⏳ Timed out with no tiles opened. Refunded **${bet.toLocaleString()} coins**.`
                    ),
                    '#95A5A6'
                  ),
                ],
                components: buildBoardRows(true),
              }).catch(() => {});
            }
          } catch (err) {
            console.error('Mines End Error:', err);
          } finally {
            activeGambling.delete(message.author.id);
          }
        });
      } catch (err) {
        activeGambling.delete(message.author.id);
        throw err;
      }
    },
  },
];
