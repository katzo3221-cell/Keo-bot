const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');
const { getUser } = require('../../models/User');
const { isOwner } = require('../../utils/helpers');
const { activeGambling, validateBet, extractBetAndOpponent } = require('../../utils/gamblingState');
const { L, isEn } = require('../../utils/i18n');

// နှိပ်သူတစ်ဦးတည်းသာ မြင်ရစေမည့် Ephemeral Flag (64)
const EPHEMERAL_FLAG = MessageFlags?.Ephemeral ?? 64;

function getRpsLabels(langTarget) {
  return isEn(langTarget)
    ? { rock: '🪨 Rock', scissors: '✂️ Scissors', paper: '📄 Paper' }
    : { rock: '🪨 ကျောက်တုံး', scissors: '✂️ ကတ်ကြေး', paper: '📄 စက္ကူ' };
}

function getCounterLabels(langTarget) {
  return isEn(langTarget)
    ? { rock: '📄 Paper', scissors: '🪨 Rock', paper: '✂️ Scissors' }
    : { rock: '📄 စက္ကူ', scissors: '🪨 ကျောက်တုံး', paper: '✂️ ကတ်ကြေး' };
}

module.exports = [
  // သူငယ်ချင်းချင်း ကျောက်တုံး-ကတ်ကြေး-စက္ကူ လောင်းကစား (Krps / Kduel @user <amount>)
  {
    names: ['rps', 'duel'],
    async execute(message, args, user) {
      if (activeGambling.has(message.author.id)) {
        return message.reply(
          L(
            user,
            '🎲 သင်သည် လောင်းကစားပွဲတစ်ခု ကစားနေဆဲ ဖြစ်ပါတယ်! အရင်ပွဲ ပြီးအောင် စောင့်ပါ။',
            '🎲 You already have an active gambling game! Finish it first.'
          )
        );
      }

      const { opponent, betArg } = extractBetAndOpponent(message, args);
      if (!opponent || opponent.bot) {
        return message.reply(
          L(
            user,
            '❌ စိန်ခေါ်မယ့် သူငယ်ချင်းကို Mention ခေါ်ပါ! (ဥပမာ - `Krps @User 1000`)',
            '❌ Please mention a friend to challenge! (e.g. `Krps @User 1000`)'
          )
        );
      }
      if (opponent.id === message.author.id) {
        return message.reply(
          L(user, '❌ ကိုယ့်ကိုယ်ကိုယ် ပြန်စိန်ခေါ်၍ မရပါ။', '❌ You cannot challenge yourself.')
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

      const { bet, error } = validateBet(
        betArg,
        user.balance,
        L(user, 'ဥပမာ - `Krps @User 1000`', 'e.g. `Krps @User 1000`'),
        user
      );
      if (error) return message.reply(error);

      const oppUser = await getUser(opponent.id, opponent.username);
      if (oppUser.balance < bet) {
        return message.reply(
          L(
            user,
            `❌ **${opponent.username}** တွင် လောင်းကြေး **${bet.toLocaleString()} coins** မလုံလောက်ပါ!`,
            `❌ **${opponent.username}** doesn't have **${bet.toLocaleString()} coins** to match this bet!`
          )
        );
      }

      activeGambling.add(message.author.id);

      try {
        const inviteEmbed = new EmbedBuilder()
          .setColor('#9B59B6')
          .setTitle(
            L(
              user,
              `🪨✂️📄 ကျောက်တုံး-ကတ်ကြေး-စက္ကူ စိန်ခေါ်မှု — ${bet.toLocaleString()} coins`,
              `🪨✂️📄 Rock-Paper-Scissors Challenge — ${bet.toLocaleString()} coins`
            )
          )
          .setDescription(
            L(
              user,
              `**${message.author.username}** က **${opponent.username}** ကို **${bet.toLocaleString()} coins** လောင်းကြေးဖြင့် စိန်ခေါ်လိုက်ပါပြီ!\n<@${opponent.id}> အနေဖြင့် **၃၀ စက္ကန့်အတွင်း** လက်ခံမလား ရွေးချယ်ပါ —`,
              `**${message.author.username}** challenged **${opponent.username}** for **${bet.toLocaleString()} coins**!\n<@${opponent.id}>, accept or decline within **30 seconds** —`
            )
          );

        const inviteRow = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId('rps_accept')
            .setLabel(L(user, '⚔️ Accept (လက်ခံမည်)', '⚔️ Accept'))
            .setStyle(ButtonStyle.Success),
          new ButtonBuilder()
            .setCustomId('rps_reject')
            .setLabel(L(user, '❌ Reject (ငြင်းပယ်မည်)', '❌ Reject'))
            .setStyle(ButtonStyle.Danger)
        );

        const challengeMsg = await message.reply({
          content: `<@${opponent.id}>`,
          embeds: [inviteEmbed],
          components: [inviteRow],
        });

        const inviteCollector = challengeMsg.createMessageComponentCollector({ time: 30000 });
        let inviteHandled = false;

        inviteCollector.on('collect', async (i) => {
          try {
            if (inviteHandled) {
              return i.deferUpdate().catch(() => {});
            }

            // Reject ခလုတ်ကို စိန်ခေါ်သူရော စိန်ခေါ်ခံရသူပါ ၂ ယောက်လုံး နှိပ်၍ ဖျက်သိမ်းနိုင်မည်
            if (i.customId === 'rps_reject') {
              if (i.user.id !== opponent.id && i.user.id !== message.author.id) {
                return i.reply({
                  content: L(
                    i.user.id,
                    '❌ ဒီစိန်ခေါ်မှုက သင့်အတွက် မဟုတ်ပါဘူး!',
                    '❌ This challenge is not for you!'
                  ),
                  flags: EPHEMERAL_FLAG,
                });
              }

              inviteHandled = true;
              inviteCollector.stop('rejected');
              activeGambling.delete(message.author.id);
              const rejectText =
                i.user.id === message.author.id
                  ? L(
                      user,
                      `❌ **${message.author.username}** က စိန်ခေါ်မှုကို ပြန်လည်ပယ်ဖျက်လိုက်ပါပြီ။`,
                      `❌ **${message.author.username}** cancelled the challenge.`
                    )
                  : L(
                      user,
                      `❌ **${opponent.username}** က စိန်ခေါ်မှုကို ငြင်းပယ်လိုက်ပါပြီ။`,
                      `❌ **${opponent.username}** declined the challenge.`
                    );
              const rejectEmbed = new EmbedBuilder()
                .setColor('#E74C3C')
                .setDescription(rejectText);
              return i.update({ content: '', embeds: [rejectEmbed], components: [] })
                .catch(() => challengeMsg.edit({ content: '', embeds: [rejectEmbed], components: [] }).catch(() => {}));
            }

            if (i.user.id !== opponent.id) {
              return i.reply({
                content: L(
                  i.user.id,
                  '❌ ဒီစိန်ခေါ်မှုက သင့်ကို ခေါ်ထားတာ မဟုတ်ပါဘူး!',
                  '❌ This challenge was not sent to you!'
                ),
                flags: EPHEMERAL_FLAG,
              });
            }

            if (i.customId === 'rps_accept') {
              if (activeGambling.has(opponent.id)) {
                return i.reply({
                  content: L(
                    i.user.id,
                    '❌ သင် အခြားလောင်းကစားပွဲ ကစားနေဆဲ ဖြစ်ပါတယ်!',
                    '❌ You are already in another gambling game!'
                  ),
                  flags: EPHEMERAL_FLAG,
                });
              }

              inviteHandled = true;
              inviteCollector.stop('accepted');
              activeGambling.add(opponent.id);

              await i.deferUpdate();

              const [freshP1, freshP2] = await Promise.all([
                getUser(message.author.id, message.author.username),
                getUser(opponent.id, opponent.username),
              ]);

              if (freshP1.balance < bet || freshP2.balance < bet) {
                activeGambling.delete(message.author.id);
                activeGambling.delete(opponent.id);
                const errEmbed = new EmbedBuilder()
                  .setColor('#E74C3C')
                  .setDescription(
                    L(
                      user,
                      '❌ ကစားသမားတစ်ဦးတွင် လောင်းကြေး မလုံလောက်တော့သဖြင့် ပွဲပျက်ပြယ်သွားပါပြီ။',
                      '❌ Match cancelled because one player no longer has enough coins.'
                    )
                  );
                return i.editReply({ content: '', embeds: [errEmbed], components: [] });
              }

              freshP1.balance -= bet;
              freshP2.balance -= bet;
              await Promise.all([freshP1.save(), freshP2.save()]);

              const choices = { [message.author.id]: null, [opponent.id]: null };
              const hostLabels = getRpsLabels(user);

              const buildPlayEmbed = (
                statusText = L(
                  user,
                  'တစ်ယောက်မမြင်အောင် အောက်ပါခလုတ်မှ ကိုယ်ကြိုက်ရာ ရွေးချယ်ပါ *(၄၅ စက္ကန့်အတွင်း)*',
                  'Pick your move secretly using the buttons below *(45 seconds)*'
                )
              ) =>
                new EmbedBuilder()
                  .setColor('#F39C12')
                  .setTitle(`🪨✂️📄 ${message.author.username} VS ${opponent.username} (Pot: ${(bet * 2).toLocaleString()} coins)`)
                  .setDescription(statusText)
                  .addFields(
                    {
                      name: `🧑 ${message.author.username}`,
                      value: choices[message.author.id]
                        ? L(user, '✅ **ရွေးချယ်ပြီး**', '✅ **Locked in**')
                        : L(user, '⏳ **စဉ်းစားနေဆဲ**', '⏳ **Choosing...**'),
                      inline: true,
                    },
                    {
                      name: `🧑 ${opponent.username}`,
                      value: choices[opponent.id]
                        ? L(user, '✅ **ရွေးချယ်ပြီး**', '✅ **Locked in**')
                        : L(user, '⏳ **စဉ်းစားနေဆဲ**', '⏳ **Choosing...**'),
                      inline: true,
                    }
                  );

              const playRow = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId('rps_rock').setLabel(hostLabels.rock).setStyle(ButtonStyle.Secondary),
                new ButtonBuilder().setCustomId('rps_scissors').setLabel(hostLabels.scissors).setStyle(ButtonStyle.Secondary),
                new ButtonBuilder().setCustomId('rps_paper').setLabel(hostLabels.paper).setStyle(ButtonStyle.Secondary),
                new ButtonBuilder().setCustomId('rps_info').setEmoji('ℹ️').setStyle(ButtonStyle.Secondary)
              );

              await i.editReply({ content: '', embeds: [buildPlayEmbed()], components: [playRow] });

              const gameCollector = challengeMsg.createMessageComponentCollector({ time: 45000 });

              gameCollector.on('collect', async (btn) => {
                try {
                  const btnLabels = getRpsLabels(btn.user.id);
                  const btnCounters = getCounterLabels(btn.user.id);

                  // ℹ️ ခလုတ် — Owner နှိပ်လျှင် တစ်ဖက်လူ ရွေးထားတာကို Ephemeral ဖြင့် ပြမည်
                  if (btn.customId === 'rps_info') {
                    if (isOwner(btn.user.id)) {
                      const p1Pick = choices[message.author.id];
                      const p2Pick = choices[opponent.id];

                      if (btn.user.id === message.author.id || btn.user.id === opponent.id) {
                        const oppId = btn.user.id === message.author.id ? opponent.id : message.author.id;
                        const oppName = btn.user.id === message.author.id ? opponent.username : message.author.username;
                        const oppChoice = choices[oppId];

                        if (!oppChoice) {
                          return btn.reply({
                            content: L(
                              btn.user.id,
                              `👁️ **${oppName}** မရွေးချယ်ရသေးပါ! သူ \`✅ ရွေးချယ်ပြီး\` ဖြစ်မှ ထပ်နှိပ်ကြည့်ပါ။`,
                              `👁️ **${oppName}** hasn't picked yet! Check again once they lock in.`
                            ),
                            flags: EPHEMERAL_FLAG,
                          });
                        }

                        return btn.reply({
                          content: L(
                            btn.user.id,
                            `👁️ **${oppName}** ရွေးထားတာ: **${btnLabels[oppChoice]}**\n🏆 အနိုင်ရရန် ရွေးရမည့်အကွက်: **${btnCounters[oppChoice]}**`,
                            `👁️ **${oppName}** picked: **${btnLabels[oppChoice]}**\n🏆 Winning counter: **${btnCounters[oppChoice]}**`
                          ),
                          flags: EPHEMERAL_FLAG,
                        });
                      }

                      return btn.reply({
                        content:
                          `👁️ **RPS Live Peek**\n` +
                          `• **${message.author.username}:** ${p1Pick ? btnLabels[p1Pick] : L(btn.user.id, '⏳ မရွေးရသေး', '⏳ Not picked')}\n` +
                          `• **${opponent.username}:** ${p2Pick ? btnLabels[p2Pick] : L(btn.user.id, '⏳ မရွေးရသေး', '⏳ Not picked')}`,
                        flags: EPHEMERAL_FLAG,
                      });
                    }

                    return btn.reply({
                      content: L(
                        btn.user.id,
                        `ℹ️ **ကျောက်တုံး-ကတ်ကြေး-စက္ကူ စည်းကမ်း**\n` +
                        `• 🪨 ကျောက်တုံး ➔ ✂️ ကတ်ကြေးကို နိုင်သည်\n` +
                        `• ✂️ ကတ်ကြေး ➔ 📄 စက္ကူကို နိုင်သည်\n` +
                        `• 📄 စက္ကူ ➔ 🪨 ကျောက်တုံးကို နိုင်သည်`,
                        `ℹ️ **Rock-Paper-Scissors Rules**\n` +
                        `• 🪨 Rock beats ✂️ Scissors\n` +
                        `• ✂️ Scissors beats 📄 Paper\n` +
                        `• 📄 Paper beats 🪨 Rock`
                      ),
                      flags: EPHEMERAL_FLAG,
                    });
                  }

                  if (!['rps_rock', 'rps_scissors', 'rps_paper'].includes(btn.customId)) {
                    return btn.deferUpdate().catch(() => {});
                  }
                  if (![message.author.id, opponent.id].includes(btn.user.id)) {
                    return btn.reply({
                      content: L(
                        btn.user.id,
                        '❌ သင်က ဒီပွဲထဲက ကစားသမား မဟုတ်ပါဘူး!',
                        '❌ You are not a player in this match!'
                      ),
                      flags: EPHEMERAL_FLAG,
                    });
                  }
                  if (choices[btn.user.id]) {
                    return btn.reply({
                      content: L(
                        btn.user.id,
                        '✅ သင် ရွေးချယ်ပြီးသား ဖြစ်ပါတယ်! တခြားတစ်ယောက်ကို စောင့်ပေးပါ။',
                        '✅ You already locked in your move! Waiting for your opponent.'
                      ),
                      flags: EPHEMERAL_FLAG,
                    });
                  }

                  const picked = btn.customId.replace('rps_', '');
                  choices[btn.user.id] = picked;
                  const bothPicked = Boolean(choices[message.author.id] && choices[opponent.id]);

                  await btn.reply({
                    content: L(
                      btn.user.id,
                      `✅ သင် **${btnLabels[picked]}** ကို ရွေးချယ်လိုက်ပါပြီ!`,
                      `✅ You picked **${btnLabels[picked]}**!`
                    ),
                    flags: EPHEMERAL_FLAG,
                  });

                  if (bothPicked) {
                    gameCollector.stop('finished');
                  } else {
                    await challengeMsg.edit({ embeds: [buildPlayEmbed()], components: [playRow] }).catch(() => {});
                  }
                } catch (err) {
                  console.error('RPS Collect Error:', err);
                }
              });

              gameCollector.on('end', async (_, reason) => {
                try {
                  if (reason === 'messageDelete') {
                    const [u1, u2] = await Promise.all([
                      getUser(message.author.id, message.author.username),
                      getUser(opponent.id, opponent.username),
                    ]);
                    u1.balance += bet;
                    u2.balance += bet;
                    await Promise.all([u1.save(), u2.save()]);
                    return;
                  }

                  await challengeMsg.edit({
                    embeds: [
                      buildPlayEmbed(
                        L(user, '⏳ *ရလဒ် တွက်ချက်နေပါသည်...*', '⏳ *Calculating result...*')
                      ),
                    ],
                    components: [],
                  }).catch(() => {});

                  const c1 = choices[message.author.id];
                  const c2 = choices[opponent.id];

                  let winnerId = null;
                  let winnerName = '';
                  let desc = '';
                  let color = '#95A5A6';

                  if (!c1 && !c2) {
                    const [u1, u2] = await Promise.all([
                      getUser(message.author.id, message.author.username),
                      getUser(opponent.id, opponent.username),
                    ]);
                    u1.balance += bet;
                    u2.balance += bet;
                    await Promise.all([u1.save(), u2.save()]);
                    desc = L(
                      user,
                      `⏳ နှစ်ဖက်လုံး မရွေးချယ်သဖြင့် လောင်းကြေး **${bet.toLocaleString()} coins** စီ ပြန်အမ်းပေးလိုက်ပါပြီ။`,
                      `⏳ Neither player chose in time. Refunded **${bet.toLocaleString()} coins** to both players.`
                    );
                  } else if (!c2) {
                    winnerId = message.author.id;
                    winnerName = message.author.username;
                    desc = L(
                      user,
                      `⏳ **${opponent.username}** အချိန်မီ မရွေးချယ်သဖြင့် 🏆 **${winnerName}** အနိုင်ရပြီး **+${bet.toLocaleString()} coins** ရရှိပါတယ်!`,
                      `⏳ **${opponent.username}** timed out! 🏆 **${winnerName}** wins **+${bet.toLocaleString()} coins**!`
                    );
                  } else if (!c1) {
                    winnerId = opponent.id;
                    winnerName = opponent.username;
                    desc = L(
                      user,
                      `⏳ **${message.author.username}** အချိန်မီ မရွေးချယ်သဖြင့် 🏆 **${winnerName}** အနိုင်ရပြီး **+${bet.toLocaleString()} coins** ရရှိပါတယ်!`,
                      `⏳ **${message.author.username}** timed out! 🏆 **${winnerName}** wins **+${bet.toLocaleString()} coins**!`
                    );
                  } else if (c1 === c2) {
                    const [u1, u2] = await Promise.all([
                      getUser(message.author.id, message.author.username),
                      getUser(opponent.id, opponent.username),
                    ]);
                    u1.balance += bet;
                    u2.balance += bet;
                    await Promise.all([u1.save(), u2.save()]);
                    desc = L(
                      user,
                      `🛡️ **သရေကျပါတယ်!** နှစ်ဖက်လုံး **${hostLabels[c1]}** တူနေသဖြင့် လောင်းကြေး **${bet.toLocaleString()} coins** စီ ပြန်ရပါတယ်။`,
                      `🛡️ **Draw!** Both picked **${hostLabels[c1]}**. Refunded **${bet.toLocaleString()} coins** each.`
                    );
                  } else {
                    const p1Wins =
                      (c1 === 'rock' && c2 === 'scissors') ||
                      (c1 === 'scissors' && c2 === 'paper') ||
                      (c1 === 'paper' && c2 === 'rock');

                    winnerId = p1Wins ? message.author.id : opponent.id;
                    winnerName = p1Wins ? message.author.username : opponent.username;
                    desc = L(
                      user,
                      `🏆 **${winnerName}** က အနိုင်ရရှိပြီး **+${bet.toLocaleString()} coins** *(စုစုပေါင်း ${(bet * 2).toLocaleString()} coins)* သိမ်းပိုက်သွားပါပြီ!`,
                      `🏆 **${winnerName}** won **+${bet.toLocaleString()} coins** *(Total pot: ${(bet * 2).toLocaleString()} coins)*!`
                    );
                  }

                  if (winnerId) {
                    const winUser = await getUser(winnerId, winnerName);
                    winUser.balance += bet * 2;
                    await winUser.save();
                    color = '#2ECC71';
                  }

                  const noneText = L(user, '❌ မရွေးပါ', '❌ No pick');
                  const resultEmbed = new EmbedBuilder()
                    .setColor(color)
                    .setTitle(
                      L(
                        user,
                        `🪨✂️📄 ရလဒ် — ${message.author.username} VS ${opponent.username}`,
                        `🪨✂️📄 Result — ${message.author.username} VS ${opponent.username}`
                      )
                    )
                    .addFields(
                      { name: `🧑 ${message.author.username}`, value: c1 ? hostLabels[c1] : noneText, inline: true },
                      { name: `🧑 ${opponent.username}`, value: c2 ? hostLabels[c2] : noneText, inline: true }
                    )
                    .setDescription(desc);

                  await challengeMsg.edit({ content: '', embeds: [resultEmbed], components: [] }).catch(() => {});
                } catch (err) {
                  console.error('RPS End Error:', err);
                } finally {
                  activeGambling.delete(message.author.id);
                  activeGambling.delete(opponent.id);
                }
              });
            }
          } catch (err) {
            console.error('RPS Invite Collect Error:', err);
            activeGambling.delete(message.author.id);
            activeGambling.delete(opponent.id);
          }
        });

        inviteCollector.on('end', async (_, reason) => {
          if (reason !== 'accepted') {
            activeGambling.delete(message.author.id);
          }
          if (reason === 'time') {
            const timeoutEmbed = new EmbedBuilder()
              .setColor('#95A5A6')
              .setDescription(
                L(
                  user,
                  `⏳ **${opponent.username}** မှ ၃၀ စက္ကန့်အတွင်း ပြန်မဖြေသဖြင့် စိန်ခေါ်မှု ပျက်ပြယ်သွားပါပြီ။`,
                  `⏳ **${opponent.username}** did not respond within 30 seconds. Challenge expired.`
                )
              );
            await challengeMsg.edit({ content: '', embeds: [timeoutEmbed], components: [] }).catch(() => {});
          }
        });
      } catch (err) {
        activeGambling.delete(message.author.id);
        throw err;
      }
    },
  },
];