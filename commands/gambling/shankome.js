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
  A: 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7,
  '8': 8, '9': 9, '10': 10, J: 11, Q: 12, K: 13,
};

function evaluateSkm(hand, langTarget = 'mm') {
  const sum = hand.reduce((acc, c) => {
    if (c.rank === 'A') return acc + 1;
    if (['10', 'J', 'Q', 'K'].includes(c.rank)) return acc;
    return acc + parseInt(c.rank, 10);
  }, 0);

  const points = sum % 10;
  const isDo = hand.length === 2 && (points === 8 || points === 9);
  const allSameSuit = hand.every((c) => c.suit === hand[0].suit);
  const allSameRank = hand.every((c) => c.rank === hand[0].rank);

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

  const highestCard = Math.max(...hand.map((c) => SKM_RANK_ORDER[c.rank] || 0));
  const baseLabel = isDo
    ? L(langTarget, `🔥 ${points} ဒို`, `🔥 ${points} Do`)
    : L(langTarget, `${points} မှတ်`, `${points} pts`);
  const label = `${baseLabel}${tag ? ` • ${tag}` : ''}`;

  return { points, isDo, mult, tag, highestCard, label };
}

function compareSkmHands(h1, h2) {
  const e1 = evaluateSkm(h1);
  const e2 = evaluateSkm(h2);

  if (e1.isDo !== e2.isDo) return e1.isDo ? 1 : -1;
  if (e1.points !== e2.points) return e1.points > e2.points ? 1 : -1;
  if (e1.mult !== e2.mult) return e1.mult > e2.mult ? 1 : -1;
  if (e1.highestCard !== e2.highestCard) return e1.highestCard > e2.highestCard ? 1 : -1;
  return 0;
}

module.exports = [
  // ရှမ်းကိုးမီး — Solo & PvP (Kskm <amount> နှင့် Kskm @user <amount>)
  {
    names: ['skm', 'shan'],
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
        'Solo: `Kskm 1000` | PvP: `Kskm @User 1000`',
        user
      );
      if (error) return message.reply(error);

      // ----------------- PvP ရှမ်းကိုးမီး -----------------
      if (opponent) {
        if (opponent.bot) {
          return message.reply(
            L(user, '❌ Bot များကို PvP စိန်ခေါ်၍ မရပါ။', '❌ You cannot challenge bots to PvP.')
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
                `**${message.author.username}** က **${opponent.username}** ကို လောင်းကြေး **${bet.toLocaleString()} coins** ဖြင့် ရှမ်းကိုးမီး စိန်ခေါ်လိုက်ပါပြီ!\n` +
                `🏆 အနိုင်ရသူသည် စုစုပေါင်း **${(bet * 2).toLocaleString()} coins** ရရှိပါမည်။\n` +
                `<@${opponent.id}> အနေဖြင့် **၃၀ စက္ကန့်အတွင်း** ရွေးချယ်ပါ —`,
                `**${message.author.username}** challenged **${opponent.username}** to Shan Koe Mee for **${bet.toLocaleString()} coins**!\n` +
                `🏆 Winner takes the pot of **${(bet * 2).toLocaleString()} coins**.\n` +
                `<@${opponent.id}>, accept or decline within **30 seconds** —`
              )
            );

          const inviteRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId('skmpvp_accept')
              .setLabel(L(user, '🎴 Accept (လက်ခံမည်)', '🎴 Accept'))
              .setStyle(ButtonStyle.Success),
            new ButtonBuilder()
              .setCustomId('skmpvp_reject')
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
              if (i.customId === 'skmpvp_reject') {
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
                        `❌ **${message.author.username}** က ရှမ်းကိုးမီး PvP စိန်ခေါ်မှုကို ပြန်လည်ပယ်ဖျက်လိုက်ပါပြီ။`,
                        `❌ **${message.author.username}** cancelled the PvP Shan Koe Mee challenge.`
                      )
                    : L(
                        user,
                        `❌ **${opponent.username}** က ရှမ်းကိုးမီး PvP စိန်ခေါ်မှုကို ငြင်းပယ်လိုက်ပါပြီ။`,
                        `❌ **${opponent.username}** declined the PvP Shan Koe Mee challenge.`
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

              if (i.customId === 'skmpvp_accept') {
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

                await i.deferUpdate().catch(() => {});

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
                  return i.editReply({ content: '', embeds: [errEmbed], components: [] }).catch(() => {});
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
                  },
                  [opponent.id]: {
                    id: opponent.id,
                    name: opponent.username,
                    hand: [deck.pop(), deck.pop()],
                    done: false,
                  },
                };

                const p1 = players[message.author.id];
                const p2 = players[opponent.id];

                if (evaluateSkm(p1.hand).isDo) p1.done = true;
                if (evaluateSkm(p2.hand).isDo) p2.done = true;

                const cardWord = (n) => L(user, `${n} ချပ်`, `${n} cards`);
                const statusLabel = (p) =>
                  p.done
                    ? L(user, `✅ **အဆင်သင့်ဖြစ်ပြီ** (${cardWord(p.hand.length)})`, `✅ **Ready** (${cardWord(p.hand.length)})`)
                    : L(user, `⏳ **စဉ်းစားနေဆဲ** (${cardWord(p.hand.length)})`, `⏳ **Deciding...** (${cardWord(p.hand.length)})`);

                const buildPvpEmbed = () =>
                  new EmbedBuilder()
                    .setColor('#F39C12')
                    .setTitle(
                      L(
                        user,
                        `🎴 PvP ရှမ်းကိုးမီး: ${p1.name} VS ${p2.name} (Pot: ${(bet * 2).toLocaleString()} coins)`,
                        `🎴 PvP Shan Koe Mee: ${p1.name} VS ${p2.name} (Pot: ${(bet * 2).toLocaleString()} coins)`
                      )
                    )
                    .setDescription(
                      L(
                        user,
                        '`👁️ ကိုယ့်ဖဲကြည့်မည်` ကိုနှိပ်ပြီး **ဆွဲမည် (၁ ချပ်)** သို့မဟုတ် **ရပ်မည်** ရွေးချယ်ပါ *(၄၅ စက္ကန့်အတွင်း)*',
                        'Click `👁️ View Hand` then choose **Draw (1 card)** or **Stay** *(45 seconds)*'
                      )
                    )
                    .addFields(
                      { name: `🧑 ${p1.name}`, value: statusLabel(p1), inline: true },
                      { name: `🧑 ${p2.name}`, value: statusLabel(p2), inline: true }
                    );

                const gameRow = new ActionRowBuilder().addComponents(
                  new ButtonBuilder()
                    .setCustomId('skmpvp_view')
                    .setLabel(L(user, '👁️ ကိုယ့်ဖဲကြည့်မည်', '👁️ View Hand'))
                    .setStyle(ButtonStyle.Primary),
                  new ButtonBuilder()
                    .setCustomId('skmpvp_draw')
                    .setLabel(L(user, '🃏 ဆွဲမည် (Draw)', '🃏 Draw'))
                    .setStyle(ButtonStyle.Success),
                  new ButtonBuilder()
                    .setCustomId('skmpvp_stay')
                    .setLabel(L(user, '🛑 ရပ်မည် (Stay)', '🛑 Stay'))
                    .setStyle(ButtonStyle.Danger)
                );

                let resolved = false;
                const resolvePvpSkm = async (useEditReply = false) => {
                  if (resolved) return;
                  resolved = true;

                  try {
                    const e1 = evaluateSkm(p1.hand, user);
                    const e2 = evaluateSkm(p2.hand, user);
                    const cmp = compareSkmHands(p1.hand, p2.hand);

                    let desc = '';
                    let color = '#95A5A6';

                    if (cmp > 0) {
                      const winUser = await getUser(p1.id, p1.name);
                      winUser.balance += bet * 2;
                      await winUser.save();
                      color = '#2ECC71';
                      desc = L(
                        user,
                        `🏆 **${p1.name}** က အနိုင်ရရှိပြီး **+${bet.toLocaleString()} coins** *(စုစုပေါင်း ${(bet * 2).toLocaleString()} coins)* သိမ်းပိုက်သွားပါပြီ!`,
                        `🏆 **${p1.name}** won **+${bet.toLocaleString()} coins** *(Total pot: ${(bet * 2).toLocaleString()} coins)*!`
                      );
                    } else if (cmp < 0) {
                      const winUser = await getUser(p2.id, p2.name);
                      winUser.balance += bet * 2;
                      await winUser.save();
                      color = '#2ECC71';
                      desc = L(
                        user,
                        `🏆 **${p2.name}** က အနိုင်ရရှိပြီး **+${bet.toLocaleString()} coins** *(စုစုပေါင်း ${(bet * 2).toLocaleString()} coins)* သိမ်းပိုက်သွားပါပြီ!`,
                        `🏆 **${p2.name}** won **+${bet.toLocaleString()} coins** *(Total pot: ${(bet * 2).toLocaleString()} coins)*!`
                      );
                    } else {
                      const [u1, u2] = await Promise.all([
                        getUser(p1.id, p1.name),
                        getUser(p2.id, p2.name),
                      ]);
                      u1.balance += bet;
                      u2.balance += bet;
                      await Promise.all([u1.save(), u2.save()]);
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
                          `🎴 PvP ရှမ်းကိုးမီး ရလဒ် — ${p1.name} VS ${p2.name}`,
                          `🎴 PvP Shan Koe Mee Result — ${p1.name} VS ${p2.name}`
                        )
                      )
                      .addFields(
                        { name: `🧑 ${p1.name} (${e1.label})`, value: formatHand(p1.hand), inline: true },
                        { name: `🧑 ${p2.name} (${e2.label})`, value: formatHand(p2.hand), inline: true }
                      )
                      .setDescription(desc);

                    if (useEditReply) {
                      await i.editReply({ content: '', embeds: [finalEmbed], components: [] }).catch(() => {});
                    } else {
                      await challengeMsg.edit({ content: '', embeds: [finalEmbed], components: [] }).catch(() => {});
                    }
                  } catch (err) {
                    console.error('SKM PvP Resolve Error:', err);
                  } finally {
                    activeGambling.delete(p1.id);
                    activeGambling.delete(p2.id);
                  }
                };

                if (p1.done && p2.done) {
                  return resolvePvpSkm(true);
                }

                await i.editReply({ content: '', embeds: [buildPvpEmbed()], components: [gameRow] }).catch(() => {});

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

                    const evalNow = evaluateSkm(actor.hand, btn.user.id);

                    if (btn.customId === 'skmpvp_view') {
                      const doNote = evalNow.isDo
                        ? L(
                            btn.user.id,
                            '\n🔥 *(ဒိုကျနေသဖြင့် အလိုအလျောက် ရပ်ပြီးသားဖြစ်ပါသည်)*',
                            '\n🔥 *(Natural Do — automatically standing)*'
                          )
                        : '';
                      return btn.reply({
                        content: L(
                          btn.user.id,
                          `🎴 **သင့်လက်ရှိဖဲ (${evalNow.label}):** ${formatHand(actor.hand)}${doNote}`,
                          `🎴 **Your Hand (${evalNow.label}):** ${formatHand(actor.hand)}${doNote}`
                        ),
                        flags: EPHEMERAL_FLAG,
                      });
                    }

                    if (actor.done) {
                      return btn.reply({
                        content: L(
                          btn.user.id,
                          '✅ သင် ရွေးချယ်ပြီးသား (သို့မဟုတ် ဒိုကျပြီးသား) ဖြစ်ပါတယ်! တခြားတစ်ယောက်ကို စောင့်ပေးပါ။',
                          '✅ You already locked in (or have a Natural Do)! Waiting for your opponent.'
                        ),
                        flags: EPHEMERAL_FLAG,
                      });
                    }

                    if (btn.customId === 'skmpvp_draw') {
                      actor.hand.push(deck.pop());
                      actor.done = true;
                      const newEval = evaluateSkm(actor.hand, btn.user.id);
                      await btn.reply({
                        content: L(
                          btn.user.id,
                          `🃏 ၃ ချပ်မြောက် ဆွဲပြီး — **(${newEval.label}):** ${formatHand(actor.hand)}`,
                          `🃏 Drew 3rd card — **(${newEval.label}):** ${formatHand(actor.hand)}`
                        ),
                        flags: EPHEMERAL_FLAG,
                      });
                    } else if (btn.customId === 'skmpvp_stay') {
                      actor.done = true;
                      await btn.reply({
                        content: L(
                          btn.user.id,
                          `🛑 **${evalNow.label}** ဖြင့် ရပ်လိုက်ပါပြီ။ ဖဲ: ${formatHand(actor.hand)}`,
                          `🛑 Staying with **${evalNow.label}**. Hand: ${formatHand(actor.hand)}`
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
                    console.error('SKM PvP Collect Error:', err);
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
                      console.error('SKM PvP Refund Error:', err);
                    } finally {
                      activeGambling.delete(p1.id);
                      activeGambling.delete(p2.id);
                    }
                    return;
                  }

                  await resolvePvpSkm(false);
                });
              }
            } catch (err) {
              console.error('SKM PvP Invite Error:', err);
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
                    `⏳ **${opponent.username}** မှ ၃၀ စက္ကန့်အတွင်း ပြန်မဖြေသဖြင့် ရှမ်းကိုးမီး PvP စိန်ခေါ်မှု ပျက်ပြယ်သွားပါပြီ။`,
                    `⏳ **${opponent.username}** did not respond within 30 seconds. PvP Shan Koe Mee challenge expired.`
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

      // ----------------- SOLO ရှမ်းကိုးမီး -----------------
      activeGambling.add(message.author.id);

      try {
        const deck = createShuffledDeck();
        const freshStartUser = await getUser(message.author.id, message.author.username);
        freshStartUser.balance -= bet;
        await freshStartUser.save();

        const playerHand = [deck.pop(), deck.pop()];
        const dealerHand = [deck.pop(), deck.pop()];
        let resolved = false;

        const resolveSoloSkm = async (targetMsg = null, interaction = null) => {
          if (resolved) return;
          resolved = true;

          try {
            const pEval = evaluateSkm(playerHand, user);
            const dEvalInitial = evaluateSkm(dealerHand, user);
            if (!pEval.isDo && !dEvalInitial.isDo && dEvalInitial.points <= 4) {
              dealerHand.push(deck.pop());
            }

            const dEval = evaluateSkm(dealerHand, user);
            const freshUser = await getUser(message.author.id, message.author.username);

            // အမှတ်တူပါက အဆ (mult) ပိုကြီးသူ အနိုင်ရမည် — အဆပါတူမှသာ ဒိုင်စားမည်
            let playerWon = false;
            let tieReasonNote = '';

            if (pEval.isDo !== dEval.isDo) {
              playerWon = pEval.isDo;
            } else if (pEval.points !== dEval.points) {
              playerWon = pEval.points > dEval.points;
            } else if (pEval.mult !== dEval.mult) {
              playerWon = pEval.mult > dEval.mult;
              tieReasonNote = playerWon
                ? L(user, ' *(အမှတ်တူ အဆပိုကြီး၍ အနိုင်ရပါသည်)*', ' *(Won tie with higher multiplier)*')
                : L(user, ' *(အမှတ်တူ ဒိုင်အဆပိုကြီး၍ ရှုံးပါသည်)*', " *(Lost tie to dealer's higher multiplier)*");
            } else {
              playerWon = false;
              tieReasonNote = L(user, ' *(အမှတ်နှင့် အဆတူ ဒိုင်စားပါသည်)*', ' *(Dealer wins exact ties)*');
            }

            let desc = '';
            let color = '#E74C3C';

            if (playerWon) {
              const soloMult = pEval.mult === 3 ? 2 : pEval.mult === 2 ? 1.5 : 1;
              const winProfit = Math.floor(bet * soloMult);
              freshUser.balance += bet + winProfit;
              await freshUser.save();
              color = '#2ECC71';
              const multText =
                soloMult > 1
                  ? L(user, ` (**${soloMult}x အဆ!**)`, ` (**${soloMult}x Bonus!**)`)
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
                  `🎴 ${message.author.username} ၏ ရှမ်းကိုးမီး ရလဒ်`,
                  `🎴 ${message.author.username}'s Shan Koe Mee Result`
                )
              )
              .addFields(
                {
                  name: L(user, `🧑 သင့်ဖဲ (${pEval.label})`, `🧑 Your Hand (${pEval.label})`),
                  value: formatHand(playerHand),
                  inline: true,
                },
                {
                  name: L(user, `🤖 ဒိုင်ဖဲ (${dEval.label})`, `🤖 Dealer (${dEval.label})`),
                  value: formatHand(dealerHand),
                  inline: true,
                }
              )
              .setDescription(desc);

            if (interaction) {
              if (!interaction.replied && !interaction.deferred) {
                await interaction.update({ embeds: [finalEmbed], components: [] }).catch(async () => {
                  if (targetMsg) {
                    await targetMsg.edit({ embeds: [finalEmbed], components: [] }).catch(() => {});
                  }
                });
              } else {
                await interaction.editReply({ embeds: [finalEmbed], components: [] }).catch(async () => {
                  if (targetMsg) {
                    await targetMsg.edit({ embeds: [finalEmbed], components: [] }).catch(() => {});
                  }
                });
              }
            } else if (targetMsg) {
              await targetMsg.edit({ embeds: [finalEmbed], components: [] }).catch(() => {});
            } else {
              await message.reply({ embeds: [finalEmbed] }).catch(() => {});
            }
          } catch (err) {
            console.error('SKM Solo Resolve Error:', err);
          } finally {
            activeGambling.delete(message.author.id);
          }
        };

        if (evaluateSkm(playerHand).isDo || evaluateSkm(dealerHand).isDo) {
          return resolveSoloSkm();
        }

        const pNow = evaluateSkm(playerHand, user);
        const startEmbed = new EmbedBuilder()
          .setColor('#E67E22')
          .setTitle(
            L(
              user,
              `🎴 ${message.author.username} ၏ ရှမ်းကိုးမီး (လောင်းကြေး: ${bet.toLocaleString()} coins)`,
              `🎴 ${message.author.username}'s Shan Koe Mee (Bet: ${bet.toLocaleString()} coins)`
            )
          )
          .addFields(
            { name: L(user, `🧑 သင့်ဖဲ (${pNow.label})`, `🧑 Your Hand (${pNow.label})`), value: formatHand(playerHand), inline: true },
            { name: L(user, '🤖 ဒိုင်ဖဲ (?)', '🤖 Dealer (?)'), value: '`[ ❓ ]` `[ ❓ ]`', inline: true }
          )
          .setDescription(
            L(
              user,
              '၃ ချပ်မြောက် **ဆွဲမည်** သို့မဟုတ် **ရပ်မည်** ရွေးချယ်ပါ *(၃၀ စက္ကန့်အတွင်း)*',
              'Choose **Draw** for a 3rd card or **Stay** *(30 seconds)*'
            )
          );

        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId('skm_draw')
            .setLabel(L(user, '🃏 ဆွဲမည် (Draw)', '🃏 Draw'))
            .setStyle(ButtonStyle.Success),
          new ButtonBuilder()
            .setCustomId('skm_stay')
            .setLabel(L(user, '🛑 ရပ်မည် (Stay)', '🛑 Stay'))
            .setStyle(ButtonStyle.Danger)
        );

        const gameMsg = await message.reply({ embeds: [startEmbed], components: [row] });
        const collector = gameMsg.createMessageComponentCollector({ time: 30000 });

        collector.on('collect', async (i) => {
          try {
            if (i.user.id !== message.author.id) {
              return i.reply({
                content: L(
                  i.user.id,
                  '❌ ဒါက သင့်ရဲ့ ရှမ်းကိုးမီးပွဲ မဟုတ်ပါဘူး!',
                  '❌ This is not your Shan Koe Mee game!'
                ),
                flags: EPHEMERAL_FLAG,
              });
            }

            if (i.customId === 'skm_draw') {
              playerHand.push(deck.pop());
            }
            collector.stop('done');
            await resolveSoloSkm(gameMsg, i);
          } catch (err) {
            console.error('SKM Solo Collect Error:', err);
          }
        });

        collector.on('end', async (_, reason) => {
          if (reason === 'time') {
            await resolveSoloSkm(gameMsg);
          } else if (!resolved) {
            resolved = true;
            try {
              const freshUser = await getUser(message.author.id, message.author.username);
              freshUser.balance += bet;
              await freshUser.save();
              await gameMsg.edit({ components: [] }).catch(() => {});
            } catch (err) {
              console.error('SKM Solo Refund Error:', err);
            } finally {
              activeGambling.delete(message.author.id);
            }
          }
        });
      } catch (err) {
        activeGambling.delete(message.author.id);
        throw err;
      }
    },
  },
];