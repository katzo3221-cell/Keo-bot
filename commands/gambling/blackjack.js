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

function calcBlackjackHand(hand) {
  let total = 0;
  let aces = 0;
  for (const card of hand) {
    if (card.rank === 'A') {
      aces += 1;
      total += 11;
    } else if (['K', 'Q', 'J'].includes(card.rank)) {
      total += 10;
    } else {
      total += parseInt(card.rank, 10);
    }
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces -= 1;
  }
  return total;
}

module.exports = [
  // Blackjack ဖဲကစားခြင်း — Solo & PvP (Kbj <amount> နှင့် Kbj @user <amount>)
  {
    names: ['bj', 'blackjack'],
    async execute(message, args, user) {
      if (activeGambling.has(message.author.id)) {
        return message.reply(
          L(
            user,
            '🃏 သင်သည် လောင်းကစားပွဲတစ်ခု ကစားနေဆဲ ဖြစ်ပါတယ်! အရင်ပွဲ ပြီးအောင် ဆော့ပါ။',
            '🃏 You already have an active gambling game! Finish it first.'
          )
        );
      }

      const { opponent, betArg } = extractBetAndOpponent(message, args);
      const { bet, error } = validateBet(
        betArg,
        user.balance,
        'Solo: `Kbj 1000` | PvP: `Kbj @User 1000`',
        user
      );
      if (error) return message.reply(error);

      // ================= PvP BLACKJACK =================
      if (opponent) {
        if (opponent.bot) {
          return message.reply(
            L(user, '❌ Bot များကို PvP ဖဲစိန်ခေါ်၍ မရပါ။', '❌ You cannot challenge bots to PvP Blackjack.')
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

        const oppUser = await getUser(opponent.id, opponent.username);
        if (oppUser.balance < bet) {
          return message.reply(
            L(
              user,
              `❌ **${opponent.username}** တွင် လောင်းကြေး **${bet.toLocaleString()} coins** မလုံလောက်ပါ!`,
              `❌ **${opponent.username}** does not have **${bet.toLocaleString()} coins** to match this bet!`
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
                `🃏 PvP Blackjack စိန်ခေါ်မှု — ${bet.toLocaleString()} coins`,
                `🃏 PvP Blackjack Challenge — ${bet.toLocaleString()} coins`
              )
            )
            .setDescription(
              L(
                user,
                `**${message.author.username}** က **${opponent.username}** ကို လောင်းကြေး **${bet.toLocaleString()} coins** ဖြင့် Blackjack စိန်ခေါ်လိုက်ပါပြီ!\n` +
                `🏆 အနိုင်ရသူသည် စုစုပေါင်း **${(bet * 2).toLocaleString()} coins** ရရှိပါမည်။\n` +
                `<@${opponent.id}> အနေဖြင့် **၃၀ စက္ကန့်အတွင်း** ရွေးချယ်ပါ —`,
                `**${message.author.username}** challenged **${opponent.username}** to Blackjack for **${bet.toLocaleString()} coins**!\n` +
                `🏆 Winner takes the pot of **${(bet * 2).toLocaleString()} coins**.\n` +
                `<@${opponent.id}>, accept or decline within **30 seconds** —`
              )
            );

          const inviteRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId('bjpvp_accept')
              .setLabel(L(user, '🃏 Accept (လက်ခံမည်)', '🃏 Accept'))
              .setStyle(ButtonStyle.Success),
            new ButtonBuilder()
              .setCustomId('bjpvp_reject')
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

              // Reject ခလုတ်ကို စိန်ခေါ်သူရော စိန်ခေါ်ခံရသူပါ ၂ ယောက်လုံး နှိပ်နိုင်မည်
              if (i.customId === 'bjpvp_reject') {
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
                        `❌ **${message.author.username}** က Blackjack PvP စိန်ခေါ်မှုကို ပြန်လည်ပယ်ဖျက်လိုက်ပါပြီ။`,
                        `❌ **${message.author.username}** cancelled the PvP Blackjack challenge.`
                      )
                    : L(
                        user,
                        `❌ **${opponent.username}** က Blackjack PvP စိန်ခေါ်မှုကို ငြင်းပယ်လိုက်ပါပြီ။`,
                        `❌ **${opponent.username}** declined the PvP Blackjack challenge.`
                      );
                const rejectEmbed = new EmbedBuilder()
                  .setColor('#E74C3C')
                  .setDescription(rejectText);
                return i
                  .update({ content: '', embeds: [rejectEmbed], components: [] })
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

              if (i.customId === 'bjpvp_accept') {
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

                const deck = createShuffledDeck();
                const players = {
                  [message.author.id]: {
                    id: message.author.id,
                    name: message.author.username,
                    hand: [deck.pop(), deck.pop()],
                    done: false,
                    busted: false,
                    natural: false,
                  },
                  [opponent.id]: {
                    id: opponent.id,
                    name: opponent.username,
                    hand: [deck.pop(), deck.pop()],
                    done: false,
                    busted: false,
                    natural: false,
                  },
                };

                const p1 = players[message.author.id];
                const p2 = players[opponent.id];

                if (calcBlackjackHand(p1.hand) === 21) { p1.done = true; p1.natural = true; }
                if (calcBlackjackHand(p2.hand) === 21) { p2.done = true; p2.natural = true; }

                const cardWord = (n) => L(user, `${n} ချပ်`, `${n} cards`);
                const statusLabel = (p) => {
                  if (p.natural) return `🔥 **BLACKJACK!** (${cardWord(p.hand.length)})`;
                  if (p.busted) return `💥 **BUST!** (${cardWord(p.hand.length)})`;
                  if (p.done) return L(user, `🛑 **ရပ်ပြီး** (${cardWord(p.hand.length)})`, `🛑 **Standing** (${cardWord(p.hand.length)})`);
                  return L(user, `⏳ **ကစားနေဆဲ** (${cardWord(p.hand.length)})`, `⏳ **Playing...** (${cardWord(p.hand.length)})`);
                };

                const buildPvpEmbed = () =>
                  new EmbedBuilder()
                    .setColor('#F39C12')
                    .setTitle(`🃏 PvP Blackjack: ${p1.name} VS ${p2.name} (Pot: ${(bet * 2).toLocaleString()} coins)`)
                    .setDescription(
                      L(
                        user,
                        '`👁️ ကိုယ့်ဖဲကြည့်မည်` ကိုနှိပ်ပြီး ဖဲစစ်ကာ **Hit** သို့မဟုတ် **Stand** ရွေးချယ်ပါ *(၄၅ စက္ကန့်အတွင်း)*',
                        'Click `👁️ View Hand` to check your cards, then choose **Hit** or **Stand** *(45 seconds)*'
                      )
                    )
                    .addFields(
                      { name: `🧑 ${p1.name}`, value: statusLabel(p1), inline: true },
                      { name: `🧑 ${p2.name}`, value: statusLabel(p2), inline: true }
                    );

                const gameRow = new ActionRowBuilder().addComponents(
                  new ButtonBuilder()
                    .setCustomId('bjpvp_view')
                    .setLabel(L(user, '👁️ ကိုယ့်ဖဲကြည့်မည်', '👁️ View Hand'))
                    .setStyle(ButtonStyle.Primary),
                  new ButtonBuilder()
                    .setCustomId('bjpvp_hit')
                    .setLabel(L(user, '🃏 Hit (ထပ်ဆွဲမည်)', '🃏 Hit'))
                    .setStyle(ButtonStyle.Success),
                  new ButtonBuilder()
                    .setCustomId('bjpvp_stand')
                    .setLabel(L(user, '🛑 Stand (ရပ်မည်)', '🛑 Stand'))
                    .setStyle(ButtonStyle.Danger)
                );

                let resolved = false;
                const resolvePvpGame = async (useEditReply = false) => {
                  if (resolved) return;
                  resolved = true;

                  try {
                    const s1 = calcBlackjackHand(p1.hand);
                    const s2 = calcBlackjackHand(p2.hand);
                    const b1 = s1 > 21;
                    const b2 = s2 > 21;

                    let winner = null;
                    if (b1 && b2) {
                      winner = null;
                    } else if (b1) {
                      winner = p2;
                    } else if (b2) {
                      winner = p1;
                    } else if (s1 > s2) {
                      winner = p1;
                    } else if (s2 > s1) {
                      winner = p2;
                    } else if (p1.natural && !p2.natural) {
                      winner = p1;
                    } else if (p2.natural && !p1.natural) {
                      winner = p2;
                    }

                    let resultDesc = '';
                    let color = '#95A5A6';
                    if (winner) {
                      const winUser = await getUser(winner.id, winner.name);
                      winUser.balance += bet * 2;
                      await winUser.save();
                      color = '#2ECC71';
                      resultDesc = L(
                        user,
                        `🏆 **${winner.name}** က အနိုင်ရရှိပြီး **+${bet.toLocaleString()} coins** *(စုစုပေါင်း ${(bet * 2).toLocaleString()} coins)* သိမ်းပိုက်သွားပါပြီ!`,
                        `🏆 **${winner.name}** won **+${bet.toLocaleString()} coins** *(Total pot: ${(bet * 2).toLocaleString()} coins)*!`
                      );
                    } else {
                      const [u1, u2] = await Promise.all([
                        getUser(p1.id, p1.name),
                        getUser(p2.id, p2.name),
                      ]);
                      u1.balance += bet;
                      u2.balance += bet;
                      await Promise.all([u1.save(), u2.save()]);
                      resultDesc = L(
                        user,
                        `🛡️ **သရေကျပါတယ် (Push)!** နှစ်ဖက်လုံး လောင်းကြေး **${bet.toLocaleString()} coins** စီ ပြန်လည်ရရှိပါတယ်။`,
                        `🛡️ **Push (Draw)!** Refunded **${bet.toLocaleString()} coins** to both players.`
                      );
                    }

                    const finalEmbed = new EmbedBuilder()
                      .setColor(color)
                      .setTitle(
                        L(
                          user,
                          `🃏 PvP Blackjack ရလဒ် — ${p1.name} VS ${p2.name}`,
                          `🃏 PvP Blackjack Result — ${p1.name} VS ${p2.name}`
                        )
                      )
                      .addFields(
                        { name: `🧑 ${p1.name} (${s1}${b1 ? ' - BUST' : ''})`, value: formatHand(p1.hand), inline: true },
                        { name: `🧑 ${p2.name} (${s2}${b2 ? ' - BUST' : ''})`, value: formatHand(p2.hand), inline: true }
                      )
                      .setDescription(resultDesc);

                    if (useEditReply) {
                      await i.editReply({ content: '', embeds: [finalEmbed], components: [] }).catch(() => {});
                    } else {
                      await challengeMsg.edit({ content: '', embeds: [finalEmbed], components: [] }).catch(() => {});
                    }
                  } catch (err) {
                    console.error('Blackjack PvP Resolve Error:', err);
                  } finally {
                    activeGambling.delete(p1.id);
                    activeGambling.delete(p2.id);
                  }
                };

                if (p1.done && p2.done) {
                  return resolvePvpGame(true);
                }

                await i.editReply({ content: '', embeds: [buildPvpEmbed()], components: [gameRow] });

                const gameCollector = challengeMsg.createMessageComponentCollector({ time: 45000 });

                gameCollector.on('collect', async (btn) => {
                  try {
                    const actor = players[btn.user.id];
                    if (!actor) {
                      return btn.reply({
                        content: L(
                          btn.user.id,
                          '❌ သင်က ဒီပွဲထဲက ကစားသမား မဟုတ်ပါဘူး!',
                          '❌ You are not a player in this match!'
                        ),
                        flags: EPHEMERAL_FLAG,
                      });
                    }

                    if (btn.customId === 'bjpvp_view') {
                      const score = calcBlackjackHand(actor.hand);
                      return btn.reply({
                        content: L(
                          btn.user.id,
                          `🃏 **သင့်လက်ရှိဖဲ (${score} မှတ်):** ${formatHand(actor.hand)}`,
                          `🃏 **Your Hand (${score} pts):** ${formatHand(actor.hand)}`
                        ),
                        flags: EPHEMERAL_FLAG,
                      });
                    }

                    if (actor.done) {
                      return btn.reply({
                        content: L(
                          btn.user.id,
                          '✅ သင် ရပ်ပြီးသား/ပြီးဆုံးပြီးသား ဖြစ်ပါတယ်! တခြားတစ်ယောက်ကို စောင့်ပေးပါ။',
                          '✅ Your turn is already finished! Waiting for your opponent.'
                        ),
                        flags: EPHEMERAL_FLAG,
                      });
                    }

                    if (btn.customId === 'bjpvp_hit') {
                      actor.hand.push(deck.pop());
                      const score = calcBlackjackHand(actor.hand);
                      if (score > 21) {
                        actor.done = true;
                        actor.busted = true;
                      } else if (score === 21) {
                        actor.done = true;
                      }

                      const bustNote = actor.busted
                        ? L(btn.user.id, '\n💥 **21 ကျော်သွားပါပြီ (BUST)!**', '\n💥 **Over 21 (BUST)!**')
                        : '';
                      await btn.reply({
                        content: L(
                          btn.user.id,
                          `🃏 ဖဲထပ်ဆွဲပြီး — **(${score} မှတ်):** ${formatHand(actor.hand)}${bustNote}`,
                          `🃏 Hit — **(${score} pts):** ${formatHand(actor.hand)}${bustNote}`
                        ),
                        flags: EPHEMERAL_FLAG,
                      });
                    } else if (btn.customId === 'bjpvp_stand') {
                      actor.done = true;
                      const score = calcBlackjackHand(actor.hand);
                      await btn.reply({
                        content: L(
                          btn.user.id,
                          `🛑 **${score} မှတ်** ဖြင့် ရပ်လိုက်ပါပြီ။ ဖဲ: ${formatHand(actor.hand)}`,
                          `🛑 Standing at **${score} pts**. Hand: ${formatHand(actor.hand)}`
                        ),
                        flags: EPHEMERAL_FLAG,
                      });
                    }

                    if (p1.done && p2.done) {
                      gameCollector.stop('finished');
                    } else {
                      await challengeMsg.edit({ embeds: [buildPvpEmbed()], components: [gameRow] }).catch(() => {});
                    }
                  } catch (err) {
                    console.error('Blackjack PvP Collect Error:', err);
                  }
                });

                gameCollector.on('end', async (_, reason) => {
                  // Admin က ပွဲကစားနေတုန်း Message ဖျက်လိုက်ပါက နှစ်ဖက်လုံး ငွေပြန်အမ်းပြီး Lock ဖြုတ်မည်
                  if (reason === 'messageDelete' && !resolved) {
                    resolved = true;
                    try {
                      const [u1, u2] = await Promise.all([
                        getUser(p1.id, p1.name),
                        getUser(p2.id, p2.name),
                      ]);
                      u1.balance += bet;
                      u2.balance += bet;
                      await Promise.all([u1.save(), u2.save()]);
                    } catch (err) {
                      console.error('Blackjack PvP Refund Error:', err);
                    } finally {
                      activeGambling.delete(p1.id);
                      activeGambling.delete(p2.id);
                    }
                    return;
                  }

                  await resolvePvpGame(false);
                });
              }
            } catch (err) {
              console.error('Blackjack PvP Invite Error:', err);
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
                    `⏳ **${opponent.username}** မှ ၃၀ စက္ကန့်အတွင်း ပြန်မဖြေသဖြင့် PvP Blackjack စိန်ခေါ်မှု ပျက်ပြယ်သွားပါပြီ။`,
                    `⏳ **${opponent.username}** did not respond within 30 seconds. PvP Blackjack challenge expired.`
                  )
                );
              await challengeMsg.edit({ content: '', embeds: [timeoutEmbed], components: [] }).catch(() => {});
            }
          });
        } catch (err) {
          activeGambling.delete(message.author.id);
          throw err;
        }

        return;
      }

      // ================= SOLO BLACKJACK =================
      activeGambling.add(message.author.id);

      try {
        const deck = createShuffledDeck();
        user.balance -= bet;
        await user.save();

        const playerHand = [deck.pop(), deck.pop()];
        const dealerHand = [deck.pop(), deck.pop()];
        const playerTotal = calcBlackjackHand(playerHand);
        const dealerTotal = calcBlackjackHand(dealerHand);

        if (playerTotal === 21) {
          activeGambling.delete(message.author.id);
          if (dealerTotal === 21) {
            user.balance += bet;
            await user.save();
            const pushEmbed = new EmbedBuilder()
              .setColor('#95A5A6')
              .setTitle(L(user, '🃏 Blackjack — သရေကျပါသည် (Push)!', '🃏 Blackjack — Push (Draw)!'))
              .addFields(
                { name: `🧑 ${message.author.username} (21)`, value: formatHand(playerHand), inline: true },
                { name: '🤖 Dealer (21)', value: formatHand(dealerHand), inline: true }
              )
              .setDescription(
                L(
                  user,
                  `နှစ်ဖက်လုံး Blackjack ကျသဖြင့် လောင်းကြေး **${bet.toLocaleString()} coins** အရင်းပြန်ရပါတယ်။`,
                  `Both hit Blackjack! Your **${bet.toLocaleString()} coins** bet has been refunded.`
                )
              );
            return message.reply({ embeds: [pushEmbed] });
          }

          const payout = Math.floor(bet * 2.5);
          const profit = payout - bet;
          user.balance += payout;
          await user.save();

          const bjEmbed = new EmbedBuilder()
            .setColor('#FFD700')
            .setTitle('🃏 BLACKJACK! (1.5x WIN)')
            .addFields(
              { name: `🧑 ${message.author.username} (21)`, value: formatHand(playerHand), inline: true },
              { name: `🤖 Dealer (${dealerTotal})`, value: formatHand(dealerHand), inline: true }
            )
            .setDescription(
              L(
                user,
                `🔥 **BLACKJACK!** **+${profit.toLocaleString()} coins** အနိုင်ရရှိပါတယ်!`,
                `🔥 **BLACKJACK!** You won **+${profit.toLocaleString()} coins**!`
              )
            );
          return message.reply({ embeds: [bjEmbed] });
        }

        const buildGameEmbed = (statusText, color = '#2B2D31', revealDealer = false) => {
          const pScore = calcBlackjackHand(playerHand);
          const dScore = revealDealer ? calcBlackjackHand(dealerHand) : '?';
          return new EmbedBuilder()
            .setColor(color)
            .setTitle(
              L(
                user,
                `🃏 ${message.author.username} ၏ Blackjack (လောင်းကြေး: ${bet.toLocaleString()} coins)`,
                `🃏 ${message.author.username}'s Blackjack (Bet: ${bet.toLocaleString()} coins)`
              )
            )
            .addFields(
              { name: L(user, `🧑 သင့်ဖဲ (${pScore})`, `🧑 Your Hand (${pScore})`), value: formatHand(playerHand), inline: true },
              { name: `🤖 Dealer (${dScore})`, value: formatHand(dealerHand, !revealDealer), inline: true }
            )
            .setDescription(statusText);
        };

        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId('bj_hit')
            .setLabel(L(user, '🃏 Hit (ထပ်ဆွဲမည်)', '🃏 Hit'))
            .setStyle(ButtonStyle.Success),
          new ButtonBuilder()
            .setCustomId('bj_stand')
            .setLabel(L(user, '🛑 Stand (ရပ်မည်)', '🛑 Stand'))
            .setStyle(ButtonStyle.Danger)
        );

        const gameMsg = await message.reply({
          embeds: [
            buildGameEmbed(
              L(
                user,
                'အောက်ပါ ခလုတ်များကို နှိပ်၍ ကစားပါ *(၃၀ စက္ကန့်အတွင်း)*',
                'Click **Hit** or **Stand** below *(30 seconds)*'
              )
            ),
          ],
          components: [row],
        });

        const collector = gameMsg.createMessageComponentCollector({ time: 30000 });
        let ended = false;

        collector.on('collect', async (i) => {
          try {
            if (i.user.id !== message.author.id) {
              return i.reply({
                content: L(
                  i.user.id,
                  '❌ ဒါက သင့်ရဲ့ Blackjack ပွဲမဟုတ်ပါဘူး!',
                  '❌ This is not your Blackjack game!'
                ),
                flags: EPHEMERAL_FLAG,
              });
            }
            if (ended) return;

            if (i.customId === 'bj_hit') {
              playerHand.push(deck.pop());
              const newTotal = calcBlackjackHand(playerHand);

              if (newTotal > 21) {
                ended = true;
                collector.stop('bust');
                return i.update({
                  embeds: [
                    buildGameEmbed(
                      L(
                        user,
                        `💥 **BUST! (${newTotal} မှတ် — 21 ကျော်သွားပါပြီ)**\n💸 **-${bet.toLocaleString()} coins** ရှုံးသွားပါတယ်။`,
                        `💥 **BUST! (${newTotal} pts — Over 21)**\n💸 You lost **-${bet.toLocaleString()} coins**.`
                      ),
                      '#E74C3C',
                      true
                    ),
                  ],
                  components: [],
                });
              }

              if (newTotal === 21) {
                await i.deferUpdate();
                collector.stop('stand');
              } else {
                await i.update({
                  embeds: [
                    buildGameEmbed(
                      L(
                        user,
                        'အောက်ပါ ခလုတ်များကို နှိပ်၍ ဆက်ကစားပါ',
                        'Click **Hit** or **Stand** to continue'
                      )
                    ),
                  ],
                  components: [row],
                });
              }
            } else if (i.customId === 'bj_stand') {
              await i.deferUpdate();
              collector.stop('stand');
            }
          } catch (err) {
            console.error('Blackjack Solo Collect Error:', err);
          }
        });

        collector.on('end', async (_, reason) => {
          try {
            if (ended || reason === 'bust') return;
            ended = true;

            // Admin က Message ဖျက်လိုက်ပါက ငွေပြန်အမ်းမည်
            if (reason === 'messageDelete') {
              const freshUser = await getUser(message.author.id, message.author.username);
              freshUser.balance += bet;
              await freshUser.save();
              return;
            }

            while (calcBlackjackHand(dealerHand) < 17) {
              dealerHand.push(deck.pop());
            }

            const finalPlayer = calcBlackjackHand(playerHand);
            const finalDealer = calcBlackjackHand(dealerHand);
            const freshUser = await getUser(message.author.id, message.author.username);

            if (finalDealer > 21 || finalPlayer > finalDealer) {
              freshUser.balance += bet * 2;
              await freshUser.save();
              const winReason =
                finalDealer > 21
                  ? L(
                      user,
                      `Dealer Bust (${finalDealer}) ဖြစ်သွားပါတယ်!`,
                      `Dealer busted (${finalDealer})!`
                    )
                  : L(
                      user,
                      `${finalPlayer} ဖြင့် Dealer (${finalDealer}) ကို အနိုင်ရပါတယ်!`,
                      `Your ${finalPlayer} beat Dealer's ${finalDealer}!`
                    );
              await gameMsg
                .edit({
                  embeds: [
                    buildGameEmbed(
                      L(
                        user,
                        `🎉 **အနိုင်ရရှိပါတယ်!** ${winReason}\n💰 **+${bet.toLocaleString()} coins** ရရှိပါတယ်!`,
                        `🎉 **You Won!** ${winReason}\n💰 **+${bet.toLocaleString()} coins**!`
                      ),
                      '#2ECC71',
                      true
                    ),
                  ],
                  components: [],
                })
                .catch(() => {});
            } else if (finalPlayer === finalDealer) {
              freshUser.balance += bet;
              await freshUser.save();
              await gameMsg
                .edit({
                  embeds: [
                    buildGameEmbed(
                      L(
                        user,
                        `🛡️ **သရေကျပါတယ် (Push)!** နှစ်ဖက်လုံး **${finalPlayer}** မှတ် တူနေသဖြင့် အရင်းပြန်ရပါတယ်။`,
                        `🛡️ **Push (Draw)!** Both tied at **${finalPlayer}**. Your bet was refunded.`
                      ),
                      '#95A5A6',
                      true
                    ),
                  ],
                  components: [],
                })
                .catch(() => {});
            } else {
              const timeoutNote =
                reason === 'time'
                  ? L(
                      user,
                      '*(အချိန်စေ့သွားသဖြင့် အလိုအလျောက် Stand လုပ်လိုက်ပါသည်)*\n',
                      '*(Timed out — automatically stood)*\n'
                    )
                  : '';
              await gameMsg
                .edit({
                  embeds: [
                    buildGameEmbed(
                      L(
                        user,
                        `${timeoutNote}💸 **ရှုံးသွားပါတယ်!** Dealer က **${finalDealer}** မှတ်ဖြင့် အနိုင်ရသွားပါတယ်။ (**-${bet.toLocaleString()} coins**)`,
                        `${timeoutNote}💸 **You Lost!** Dealer won with **${finalDealer}**. (**-${bet.toLocaleString()} coins**)`
                      ),
                      '#E74C3C',
                      true
                    ),
                  ],
                  components: [],
                })
                .catch(() => {});
            }
          } catch (err) {
            console.error('Blackjack Solo End Error:', err);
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