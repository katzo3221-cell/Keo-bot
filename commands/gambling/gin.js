const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');
const { getUser } = require('../../models/User');
const { isOwner } = require('../../utils/helpers');
const { activeGambling, sleep, validateBet } = require('../../utils/gamblingState');
const { L, isEn } = require('../../utils/i18n');

// နှိပ်သူတစ်ဦးတည်းသာ မြင်ရစေမည့် Ephemeral Flag (64)
const EPHEMERAL_FLAG = MessageFlags?.Ephemeral ?? 64;

const GIN_ANIMALS = [
  { id: 'tiger', emoji: '🐯', name: 'ကျား', enName: 'Tiger', aliases: ['tiger', 't', 'ကျား'] },
  { id: 'rooster', emoji: '🐓', name: 'ကြက်', enName: 'Rooster', aliases: ['rooster', 'chicken', 'r', 'c', 'ကြက်'] },
  { id: 'fish', emoji: '🐟', name: 'ငါး', enName: 'Fish', aliases: ['fish', 'f', 'ငါး'] },
  { id: 'crab', emoji: '🦀', name: 'ဂဏန်း', enName: 'Crab', aliases: ['crab', 'cr', 'ဂဏန်း'] },
  { id: 'shrimp', emoji: '🦐', name: 'ပုစွန်', enName: 'Shrimp', aliases: ['shrimp', 'prawn', 's', 'p', 'ပုစွန်'] },
  { id: 'gourd', emoji: '🍐', name: 'ဘူးသီး', enName: 'Gourd', aliases: ['gourd', 'calabash', 'g', 'b', 'ဘူးသီး'] },
];

function getAnimalName(animal, langTarget) {
  return isEn(langTarget) ? animal.enName : animal.name;
}

function getGinRulesText(langTarget) {
  return L(
    langTarget,
    'ℹ️ **ခြောက်ကောင်ဂျင် ကစားနည်း**\n' +
    '• 🐯 ကျား • 🐓 ကြက် • 🐟 ငါး • 🦀 ဂဏန်း • 🦐 ပုစွန် • 🍐 ဘူးသီး ထဲမှ ၁ ကောင်ရွေးလောင်းပါ။\n' +
    '• ၁ ကောင်တူ = **1x** | ၂ ကောင်တူ = **2x** | ၃ ကောင်လုံးတူ = **5x JACKPOT!**\n' +
    '• အမြန်လောင်းရန်: `Kgin <amount> <အကောင်>` သို့မဟုတ် `Kgin <အကောင်> <amount>`',
    'ℹ️ **How to Play 6-Animal Gin**\n' +
    '• Pick one animal: 🐯 Tiger • 🐓 Rooster • 🐟 Fish • 🦀 Crab • 🦐 Shrimp • 🍐 Gourd.\n' +
    '• 1 match = **1x** | 2 matches = **2x** | 3 matches = **5x JACKPOT!**\n' +
    '• Quick bet: `Kgin <amount> <animal>` or `Kgin <animal> <amount>`'
  );
}

// User တစ်ဦးချင်းစီအတွက် နောက်တစ်လှည့်ကျမည့် အံစာ ၃ လုံး ကြိုသိမ်းထားခြင်း
const nextGinQueue = new Map();

function findGinAnimal(raw) {
  if (!raw) return null;
  const q = raw.toLowerCase().trim();
  return GIN_ANIMALS.find((a) => a.aliases.includes(q)) || null;
}

function rollFairGinDie() {
  return GIN_ANIMALS[Math.floor(Math.random() * GIN_ANIMALS.length)];
}

function rollThreeGinDice() {
  return [rollFairGinDie(), rollFairGinDie(), rollFairGinDie()];
}

function peekNextGinRoll(userId) {
  if (!nextGinQueue.has(userId)) {
    nextGinQueue.set(userId, rollThreeGinDice());
  }
  return nextGinQueue.get(userId);
}

function consumeNextGinRoll(userId) {
  const rolls = peekNextGinRoll(userId);
  nextGinQueue.delete(userId);
  return rolls;
}

// Owner ကြည့်ရန် ကြိုတင်ရလဒ်နှင့် အကောင်းဆုံးအကွက် စာသားထုတ်ပေးခြင်း
function formatOwnerGinPeek(rolls, title, langTarget) {
  const [r1, r2, r3] = rolls;
  const counts = new Map();
  for (const r of rolls) {
    counts.set(r.id, (counts.get(r.id) || 0) + 1);
  }

  let bestCount = 0;
  for (const c of counts.values()) {
    if (c > bestCount) bestCount = c;
  }

  const bestAnimals = GIN_ANIMALS.filter((a) => counts.get(a.id) === bestCount);
  const multLabel = bestCount === 3 ? '5x JACKPOT!' : `${bestCount}x`;
  const bestText = bestAnimals.map((a) => `${a.emoji} ${getAnimalName(a, langTarget)}`).join(' / ');

  return (
    `👁️ **${title}**\n` +
    `🎲 **[ ${r1.emoji} ${getAnimalName(r1, langTarget)} | ${r2.emoji} ${getAnimalName(r2, langTarget)} | ${r3.emoji} ${getAnimalName(r3, langTarget)} ]**\n` +
    L(
      langTarget,
      `🏆 အကောင်းဆုံးအကွက်: **${bestText} (${multLabel})**`,
      `🏆 Best pick: **${bestText} (${multLabel})**`
    )
  );
}

// ရလဒ်ထွက်ပြီးနောက် Direct Mode အတွက် Next Spin ကြိုကြည့်နိုင်မည့် ℹ️ ခလုတ် ချိတ်ဆက်ခြင်း
function attachResultInfoCollector(msg) {
  const infoCollector = msg.createMessageComponentCollector({ time: 60000 });

  infoCollector.on('collect', async (btn) => {
    try {
      if (btn.customId !== 'gin_next_info') {
        return btn.deferUpdate().catch(() => {});
      }

      if (isOwner(btn.user.id)) {
        const nextRolls = peekNextGinRoll(btn.user.id);
        return btn.reply({
          content: formatOwnerGinPeek(
            nextRolls,
            L(btn.user.id, 'သင့်နောက်တစ်လှည့် ဂျင်ရလဒ် (Next Spin)', 'Your Next Gin Spin'),
            btn.user.id
          ),
          flags: EPHEMERAL_FLAG,
        });
      }

      return btn.reply({
        content: getGinRulesText(btn.user.id),
        flags: EPHEMERAL_FLAG,
      });
    } catch (err) {
      console.error('Gin Info Collect Error:', err);
    }
  });

  infoCollector.on('end', async () => {
    await msg.edit({ components: [] }).catch(() => {});
  });
}

module.exports = [
  // ခြောက်ကောင်ဂျင် (Kgin / Kkl / K6animal) — 1x / 2x / 5x
  {
    names: ['gin', 'kl', '6animal'],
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

      let betArg = args[0];
      let directAnimal = findGinAnimal(args[1]);
      if (!directAnimal && findGinAnimal(args[0])) {
        directAnimal = findGinAnimal(args[0]);
        betArg = args[1];
      }

      const { bet, error } = validateBet(
        betArg,
        user.balance,
        L(user, 'ဥပမာ - `Kgin 1000` သို့မဟုတ် `Kgin 1000 tiger`', 'e.g. `Kgin 1000` or `Kgin 1000 tiger`'),
        user
      );
      if (error) return message.reply(error);

      const runGinRoll = async (chosenAnimal, msgOrInteraction, isInteraction = false) => {
        try {
          if (isInteraction) {
            await msgOrInteraction.deferUpdate();
          }

          const freshUser = await getUser(message.author.id, message.author.username);
          if (freshUser.balance < bet) {
            const errText = L(user, '❌ လက်ကျန်ငွေ မလုံလောက်တော့ပါ!', '❌ Insufficient balance!');
            return isInteraction
              ? msgOrInteraction.editReply({ content: errText, embeds: [], components: [] })
              : message.reply(errText);
          }

          freshUser.balance -= bet;
          await freshUser.save();

          const chosenLabel = `${chosenAnimal.emoji} ${getAnimalName(chosenAnimal, user)}`;
          const spinningText = L(
            user,
            `🎲 **${chosenLabel}** ကို **${bet.toLocaleString()} coins** လောင်းပြီး ခြောက်ကောင်ဂျင် ခေါက်လိုက်ပါပြီ...\n**[ 🔄 | 🔄 | 🔄 ]** *အံစာ ၃ လုံး လှိမ့်နေပါသည်...*`,
            `🎲 Bet **${bet.toLocaleString()} coins** on **${chosenLabel}** and shook the Gin dice...\n**[ 🔄 | 🔄 | 🔄 ]** *Rolling 3 dice...*`
          );

          let msg;
          if (isInteraction) {
            msg = await msgOrInteraction.editReply({ content: spinningText, embeds: [], components: [] });
          } else {
            msg = await message.reply(spinningText);
          }

          await sleep(1200);

          const rolls = consumeNextGinRoll(message.author.id);
          const [r1, r2, r3] = rolls;

          const matches = rolls.filter((a) => a.id === chosenAnimal.id).length;
          const board = `🎲 **[ ${r1.emoji} ${getAnimalName(r1, user)} | ${r2.emoji} ${getAnimalName(r2, user)} | ${r3.emoji} ${getAnimalName(r3, user)} ]**`;

          const resultInfoRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId('gin_next_info')
              .setEmoji('ℹ️')
              .setStyle(ButtonStyle.Secondary)
          );

          if (matches > 0) {
            const mult = matches === 3 ? 5 : matches;
            const profit = bet * mult;
            const winUser = await getUser(message.author.id, message.author.username);
            winUser.balance += bet + profit;
            await winUser.save();

            const jackpotNote = matches === 3 ? ' 🔥 **(TRIPLE 5x JACKPOT!)**' : '';
            await msg.edit({
              content: L(
                user,
                `${board}\n🎉 **${chosenLabel} ${matches} ကောင် တူသွားပါတယ်!**${jackpotNote}\n💰 **+${profit.toLocaleString()} coins** အနိုင်ရရှိပါတယ်!`,
                `${board}\n🎉 **${chosenLabel} matched ${matches} time(s)!**${jackpotNote}\n💰 You won **+${profit.toLocaleString()} coins**!`
              ),
              components: [resultInfoRow],
            });
            attachResultInfoCollector(msg);
            return;
          }

          await msg.edit({
            content: L(
              user,
              `${board}\n💸 **${chosenLabel}** တစ်ကောင်မှ မပါသဖြင့် **-${bet.toLocaleString()} coins** ရှုံးသွားပါတယ်။`,
              `${board}\n💸 No **${chosenLabel}** rolled! You lost **-${bet.toLocaleString()} coins**.`
            ),
            components: [resultInfoRow],
          });
          attachResultInfoCollector(msg);
        } catch (err) {
          console.error('Gin Roll Error:', err);
        } finally {
          activeGambling.delete(message.author.id);
        }
      };

      if (directAnimal) {
        activeGambling.add(message.author.id);
        return runGinRoll(directAnimal, message, false);
      }

      activeGambling.add(message.author.id);
      let picked = false;

      try {
        const pickEmbed = new EmbedBuilder()
          .setColor('#1ABC9C')
          .setTitle(
            L(
              user,
              `🎲 ခြောက်ကောင်ဂျင် — လောင်းကြေး ${bet.toLocaleString()} coins`,
              `🎲 6-Animal Gin — Bet ${bet.toLocaleString()} coins`
            )
          )
          .setDescription(
            L(
              user,
              'လောင်းမည့် အကောင်ကို အောက်ပါခလုတ်များမှ ရွေးချယ်ပါ *(၃၀ စက္ကန့်အတွင်း)*\n• ၁ ကောင်တူ = **1x** | ၂ ကောင်တူ = **2x** | ၃ ကောင်လုံးတူ = **5x JACKPOT!**',
              'Choose an animal below within **30 seconds**\n• 1 match = **1x** | 2 matches = **2x** | 3 matches = **5x JACKPOT!**'
            )
          );

        const row1 = new ActionRowBuilder().addComponents(
          GIN_ANIMALS.slice(0, 3).map((a) =>
            new ButtonBuilder()
              .setCustomId(`gin_${a.id}`)
              .setLabel(`${a.emoji} ${getAnimalName(a, user)}`)
              .setStyle(ButtonStyle.Secondary)
          )
        );
        const row2 = new ActionRowBuilder().addComponents(
          GIN_ANIMALS.slice(3, 6).map((a) =>
            new ButtonBuilder()
              .setCustomId(`gin_${a.id}`)
              .setLabel(`${a.emoji} ${getAnimalName(a, user)}`)
              .setStyle(ButtonStyle.Secondary)
          )
        );
        const row3 = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('gin_info').setEmoji('ℹ️').setStyle(ButtonStyle.Secondary)
        );

        const pickMsg = await message.reply({ embeds: [pickEmbed], components: [row1, row2, row3] });
        const collector = pickMsg.createMessageComponentCollector({ time: 30000 });

        collector.on('collect', async (i) => {
          try {
            if (i.customId === 'gin_info') {
              if (isOwner(i.user.id)) {
                const upcoming = peekNextGinRoll(message.author.id);
                return i.reply({
                  content: formatOwnerGinPeek(
                    upcoming,
                    L(
                      i.user.id,
                      `${message.author.username} ၏ လက်ရှိလှည့်မည့် ဂျင်ရလဒ်`,
                      `${message.author.username}'s Upcoming Gin Roll`
                    ),
                    i.user.id
                  ),
                  flags: EPHEMERAL_FLAG,
                });
              }

              return i.reply({
                content: getGinRulesText(i.user.id),
                flags: EPHEMERAL_FLAG,
              });
            }

            if (i.user.id !== message.author.id) {
              return i.reply({
                content: L(
                  i.user.id,
                  '❌ ဒါက သင့်ရဲ့ ခြောက်ကောင်ဂျင်ပွဲ မဟုတ်ပါဘူး!',
                  '❌ This is not your Gin game!'
                ),
                flags: EPHEMERAL_FLAG,
              });
            }

            if (picked) {
              return i.deferUpdate().catch(() => {});
            }

            const chosenId = i.customId.replace('gin_', '');
            const chosenAnimal = GIN_ANIMALS.find((a) => a.id === chosenId);
            if (!chosenAnimal) {
              return i.deferUpdate().catch(() => {});
            }

            picked = true;
            collector.stop('picked');
            await runGinRoll(chosenAnimal, i, true);
          } catch (err) {
            console.error('Gin Pick Collect Error:', err);
          }
        });

        collector.on('end', async (_, reason) => {
          if (!picked) {
            activeGambling.delete(message.author.id);
          }
          if (reason === 'time') {
            await pickMsg
              .edit({
                content: L(
                  user,
                  '⏳ အချိန်စေ့သွားသဖြင့် ခြောက်ကောင်ဂျင်ပွဲ ပျက်ပြယ်သွားပါပြီ။',
                  '⏳ Timed out! 6-Animal Gin game cancelled.'
                ),
                embeds: [],
                components: [],
              })
              .catch(() => {});
          }
        });
      } catch (err) {
        activeGambling.delete(message.author.id);
        throw err;
      }
    },
  },
];