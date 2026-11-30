const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  AttachmentBuilder,
  MessageFlags,
} = require('discord.js');
const {
  getUser,
  addBattleExpReward,
  tryDropBattleCrate,
  updateQuestProgress,
  DAILY_BATTLE_CRATE_LIMIT,
} = require('../../models/User');
const {
  hasAnyAnimal,
  getBattleStats,
  generateWildEnemy,
  handleTeamCommand,
} = require('../../utils/battleHelper');
const {
  buildBattleUnits,
  simulateBattle,
  pickArenaAndEnemy,
} = require('../../utils/battleEngine');
const { renderBattleCard } = require('../../utils/battleCanvas');
const { CRATE_CODE, CRATE_EMOJI } = require('../../data/shopItems');
const { L, isEn } = require('../../utils/i18n');

const EPHEMERAL_FLAG = MessageFlags?.Ephemeral ?? 64;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function formatPvpLevelUp(langTarget, username, userObj, expRes) {
  if (!expRes.leveledUp) return '';
  const crateNote =
    expRes.rewardCrates > 0
      ? L(
          langTarget,
          ` နှင့် \`${CRATE_CODE}\` ${CRATE_EMOJI} **+${expRes.rewardCrates} လုံး**`,
          ` & \`${CRATE_CODE}\` ${CRATE_EMOJI} **+${expRes.rewardCrates}**`
        )
      : '';
  return `\n🔥 **BATTLE LEVEL UP!** **${username}** ➔ **Battle Lv.${userObj.battleLevel}** (+${expRes.rewardCoins.toLocaleString()} coins${crateNote})`;
}

function formatCompactRoster(units, level) {
  return units
    .map((u) => `\`Lv.${level}\` ${u.rankEmoji}${u.emoji} — ${u.cls.icon} *${u.cls.title}*`)
    .join('\n');
}

function buildCardEmbed({
  color,
  authorName,
  authorIcon,
  description,
  leftTitle,
  leftRoster,
  rightTitle,
  rightRoster,
  imageFileName,
  footerText,
}) {
  const embed = new EmbedBuilder()
    .setColor(color)
    .setAuthor({ name: authorName, iconURL: authorIcon })
    .addFields(
      { name: leftTitle, value: leftRoster, inline: true },
      { name: rightTitle, value: rightRoster, inline: true }
    )
    .setImage(`attachment://${imageFileName}`)
    .setFooter({ text: footerText });

  if (description) {
    embed.setDescription(description);
  }
  return embed;
}

module.exports = [
  // တိရစ္ဆာန် တိုက်ခိုက်ရေး စနစ် — OwO Style HD Canvas RPG Card (Solo & PvP)
  {
    names: ['battle', 'b'],
    async execute(message, args, user) {
      if (args[0] && ['select', 'team'].includes(args[0].toLowerCase())) {
        return handleTeamCommand(message, args.slice(1), user);
      }

      const myStats = getBattleStats(user);
      if (myStats.team.length === 0) {
        if (!hasAnyAnimal(user)) {
          return message.reply(
            L(
              user,
              '❌ တိုက်ပွဲဝင်ဖို့ တိရစ္ဆာန် တစ်ကောင်မှ မရှိသေးပါဘူး! `Khunt` ရိုက်ပြီး အရင်ဖမ်းပါ။',
              '❌ You have no animals to battle with! Type `Khunt` to catch some first.'
            )
          );
        }
        return message.reply(
          L(
            user,
            '❌ တိုက်ပွဲဝင်ဖို့ **Battle Team** မရွေးချယ်ရသေးပါဘူး!\nအရင်ဆုံး `Kteam <id1> [id2] [id3]` ရိုက်ပြီး တိုက်ပွဲဝင်မယ့် အကောင်တွေကို ကိုယ်တိုင်ရွေးချယ်ပါ။',
            '❌ You have not set a **Battle Team** yet!\nUse `Kteam <id1> [id2] [id3]` to choose your battle pets first.'
          )
        );
      }

      const opponentMention = message.mentions.users.first();

      // ================= PvP CANVAS BATTLE =================
      if (opponentMention) {
        if (opponentMention.bot) {
          return message.reply(
            L(user, '❌ Bot များကို စိန်ခေါ်၍ မရပါ။', '❌ You cannot challenge bots.')
          );
        }
        if (opponentMention.id === message.author.id) {
          return message.reply(
            L(user, '❌ ကိုယ့်ကိုယ်ကိုယ် ပြန်စိန်ခေါ်၍ မရပါ။', '❌ You cannot challenge yourself.')
          );
        }

        const oppUser = await getUser(opponentMention.id, opponentMention.username);
        const oppStats = getBattleStats(oppUser);
        if (oppStats.team.length === 0) {
          return message.reply(
            L(
              user,
              `❌ **${opponentMention.username}** သည် Battle Team မရွေးချယ်ရသေးပါ။ (\`Kteam <id1> [id2] [id3]\` ဖြင့် အရင်ရွေးချယ်ရပါမည်)`,
              `❌ **${opponentMention.username}** has not set a Battle Team yet. (They need \`Kteam <id1> [id2] [id3]\`)`
            )
          );
        }

        const previewMyUnits = buildBattleUnits(myStats.team, myStats.battleLevel, 1.0);
        const previewOppUnits = buildBattleUnits(oppStats.team, oppStats.battleLevel, 1.0);

        const challengeEmbed = new EmbedBuilder()
          .setColor('#9B59B6')
          .setTitle(`⚔️ PvP Arena: ${message.author.username} VS ${opponentMention.username}`)
          .setDescription(
            L(
              user,
              `**${message.author.username}** က **${opponentMention.username}** ကို တိုက်ပွဲစိန်ခေါ်လိုက်ပါပြီ!\n<@${opponentMention.id}> အနေဖြင့် **၃၀ စက္ကန့်အတွင်း** ရွေးချယ်ပါ —`,
              `**${message.author.username}** challenged **${opponentMention.username}** to a battle!\n<@${opponentMention.id}>, choose within **30 seconds** —`
            )
          )
          .addFields(
            { name: `🛡️ ${message.author.username} (Lv.${myStats.battleLevel})`, value: formatCompactRoster(previewMyUnits, myStats.battleLevel), inline: true },
            { name: `🔥 ${opponentMention.username} (Lv.${oppStats.battleLevel})`, value: formatCompactRoster(previewOppUnits, oppStats.battleLevel), inline: true }
          );

        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId('pvp_accept')
            .setLabel(L(user, '⚔️ Accept (လက်ခံမည်)', '⚔️ Accept'))
            .setStyle(ButtonStyle.Success),
          new ButtonBuilder()
            .setCustomId('pvp_reject')
            .setLabel(L(user, '🏳️ Reject (ငြင်းပယ်မည်)', '🏳️ Reject'))
            .setStyle(ButtonStyle.Danger)
        );

        const challengeMsg = await message.reply({
          content: `<@${opponentMention.id}>`,
          embeds: [challengeEmbed],
          components: [row],
        });

        const collector = challengeMsg.createMessageComponentCollector({ time: 30000 });
        let handled = false;

        collector.on('collect', async (i) => {
          try {
            if (handled) {
              return i.deferUpdate().catch(() => {});
            }

            if (i.customId === 'pvp_reject') {
              if (i.user.id !== opponentMention.id && i.user.id !== message.author.id) {
                return i.reply({
                  content: L(
                    i.user.id,
                    '❌ ဒီစိန်ခေါ်မှုက သင့်အတွက် မဟုတ်ပါဘူး!',
                    '❌ This challenge is not for you!'
                  ),
                  flags: EPHEMERAL_FLAG,
                });
              }

              handled = true;
              collector.stop('rejected');
              const isSelfCancel = i.user.id === message.author.id;
              const rejectEmbed = new EmbedBuilder()
                .setColor('#E74C3C')
                .setTitle(
                  isSelfCancel
                    ? L(user, '🏳️ စိန်ခေါ်မှုကို ပယ်ဖျက်လိုက်ပါပြီ', '🏳️ Challenge Cancelled')
                    : L(user, '🏳️ စိန်ခေါ်မှုကို ငြင်းပယ်လိုက်ပါပြီ', '🏳️ Challenge Declined')
                )
                .setDescription(
                  isSelfCancel
                    ? L(
                        user,
                        `**${message.author.username}** က PvP တိုက်ပွဲစိန်ခေါ်မှုကို ပြန်လည်ပယ်ဖျက်လိုက်ပါပြီ။`,
                        `**${message.author.username}** cancelled the PvP battle challenge.`
                      )
                    : L(
                        user,
                        `**${opponentMention.username}** က **${message.author.username}** ၏ PvP တိုက်ပွဲစိန်ခေါ်မှုကို ငြင်းပယ်လိုက်ပါပြီ။`,
                        `**${opponentMention.username}** declined **${message.author.username}**'s PvP battle challenge.`
                      )
                );
              return i
                .update({ content: '', embeds: [rejectEmbed], components: [] })
                .catch(() => challengeMsg.edit({ content: '', embeds: [rejectEmbed], components: [] }).catch(() => {}));
            }

            if (i.user.id !== opponentMention.id) {
              return i.reply({
                content: L(
                  i.user.id,
                  '❌ ဒီစိန်ခေါ်မှုက သင့်ကို ခေါ်ထားတာ မဟုတ်ပါဘူး!',
                  '❌ This challenge was not sent to you!'
                ),
                flags: EPHEMERAL_FLAG,
              });
            }

            if (i.customId === 'pvp_accept') {
              handled = true;
              collector.stop('accepted');

              await i.deferUpdate();

              const [freshUser, freshOppUser] = await Promise.all([
                getUser(message.author.id, message.author.username),
                getUser(opponentMention.id, opponentMention.username),
              ]);
              const freshMyStats = getBattleStats(freshUser);
              const freshOppStats = getBattleStats(freshOppUser);

              if (freshMyStats.team.length === 0 || freshOppStats.team.length === 0) {
                const errEmbed = new EmbedBuilder()
                  .setColor('#E74C3C')
                  .setDescription(
                    L(
                      user,
                      '❌ ကစားသမားတစ်ဦးတွင် Battle Team မရှိတော့သဖြင့် တိုက်ပွဲပျက်ပြယ်သွားပါပြီ။',
                      '❌ Battle cancelled because one player no longer has a Battle Team.'
                    )
                  );
                return i.editReply({ content: '', embeds: [errEmbed], components: [] });
              }

              const { arena } = pickArenaAndEnemy();
              const myUnits = buildBattleUnits(freshMyStats.team, freshMyStats.battleLevel, 1.0);
              const oppUnits = buildBattleUnits(freshOppStats.team, freshOppStats.battleLevel, 1.0);
              const sim = simulateBattle(myUnits, oppUnits);
              const finalFrame = sim.frames[sim.frames.length - 1];
              const p1Won = sim.winner === 'A';
              const gainedExp = Math.floor(Math.random() * 31) + 45;

              let bonusText = '';
              let footerResult = '';

              if (p1Won) {
                const winExpRes = addBattleExpReward(freshUser, gainedExp);
                updateQuestProgress(freshUser, 'battleWin', 1);
                const loseExpRes = addBattleExpReward(freshOppUser, 10);
                const crateRes = tryDropBattleCrate(freshUser, 0.20);

                await Promise.all([freshUser.save(), freshOppUser.save()]);

                if (crateRes.dropped) {
                  bonusText += L(
                    user,
                    `\n${CRATE_EMOJI} **${message.author.username}** သည် \`${CRATE_CODE}\` +1 ရရှိပါတယ်! (${crateRes.dailyCount}/${DAILY_BATTLE_CRATE_LIMIT})`,
                    `\n${CRATE_EMOJI} **${message.author.username}** won \`${CRATE_CODE}\` +1! (${crateRes.dailyCount}/${DAILY_BATTLE_CRATE_LIMIT})`
                  );
                }
                bonusText += formatPvpLevelUp(user, message.author.username, freshUser, winExpRes);
                bonusText += formatPvpLevelUp(user, opponentMention.username, freshOppUser, loseExpRes);
                footerResult = L(
                  user,
                  `🏆 ${message.author.username} အနိုင်ရရှိပါပြီ (${sim.totalTurns} ကျော့) | +${gainedExp} Battle EXP`,
                  `🏆 ${message.author.username} won in ${sim.totalTurns} turns! | +${gainedExp} Battle EXP`
                );
              } else {
                const winExpRes = addBattleExpReward(freshOppUser, gainedExp);
                updateQuestProgress(freshOppUser, 'battleWin', 1);
                const loseExpRes = addBattleExpReward(freshUser, 10);
                const crateRes = tryDropBattleCrate(freshOppUser, 0.20);

                await Promise.all([freshUser.save(), freshOppUser.save()]);

                if (crateRes.dropped) {
                  bonusText += L(
                    user,
                    `\n${CRATE_EMOJI} **${opponentMention.username}** သည် \`${CRATE_CODE}\` +1 ရရှိပါတယ်! (${crateRes.dailyCount}/${DAILY_BATTLE_CRATE_LIMIT})`,
                    `\n${CRATE_EMOJI} **${opponentMention.username}** won \`${CRATE_CODE}\` +1! (${crateRes.dailyCount}/${DAILY_BATTLE_CRATE_LIMIT})`
                  );
                }
                bonusText += formatPvpLevelUp(user, opponentMention.username, freshOppUser, winExpRes);
                bonusText += formatPvpLevelUp(user, message.author.username, freshUser, loseExpRes);
                footerResult = L(
                  user,
                  `🏆 ${opponentMention.username} အနိုင်ရရှိပါပြီ (${sim.totalTurns} ကျော့) | +${gainedExp} Battle EXP`,
                  `🏆 ${opponentMention.username} won in ${sim.totalTurns} turns! | +${gainedExp} Battle EXP`
                );
              }

              const leftTitle = `🛡️ ${message.author.username}'s Team`;
              const rightTitle = `🔥 ${opponentMention.username}'s Team`;
              const leftRoster = formatCompactRoster(myUnits, freshMyStats.battleLevel);
              const rightRoster = formatCompactRoster(oppUnits, freshOppStats.battleLevel);

              const startBuf = await renderBattleCard(myUnits, oppUnits);
              const startFile = new AttachmentBuilder(startBuf, { name: 'pvp-start.png' });
              const startEmbed = buildCardEmbed({
                color: '#F39C12',
                authorName: `${message.author.username} VS ${opponentMention.username}`,
                authorIcon: message.author.displayAvatarURL(),
                description: `**${arena}**`,
                leftTitle,
                leftRoster,
                rightTitle,
                rightRoster,
                imageFileName: 'pvp-start.png',
                footerText: L(user, '⚔️ PvP တိုက်ပွဲ တိုက်ခိုက်နေပါသည်...', '⚔️ PvP battle in progress...'),
              });

              await i.editReply({ content: '', embeds: [startEmbed], components: [], files: [startFile] });

              const [, finalBuf] = await Promise.all([
                sleep(1300),
                renderBattleCard(finalFrame.teamA, finalFrame.teamB),
              ]);

              const finalFile = new AttachmentBuilder(finalBuf, { name: 'pvp-final.png' });
              const finalEmbed = buildCardEmbed({
                color: p1Won ? '#2ECC71' : '#E74C3C',
                authorName: `${message.author.username} VS ${opponentMention.username}`,
                authorIcon: message.author.displayAvatarURL(),
                description: `**${arena}**${bonusText}`,
                leftTitle,
                leftRoster,
                rightTitle,
                rightRoster,
                imageFileName: 'pvp-final.png',
                footerText: footerResult,
              });

              return challengeMsg.edit({ embeds: [finalEmbed], files: [finalFile], attachments: [] }).catch(() => {});
            }
          } catch (err) {
            console.error('Battle PvP Collect Error:', err);
          }
        });

        collector.on('end', async (_, reason) => {
          if (reason === 'time' && !handled) {
            const timeoutEmbed = new EmbedBuilder()
              .setColor('#95A5A6')
              .setDescription(
                L(
                  user,
                  `⏳ **${opponentMention.username}** မှ ၃၀ စက္ကန့်အတွင်း ပြန်လည်ဖြေကြားခြင်း မရှိသဖြင့် PvP စိန်ခေါ်မှု ပျက်ပြယ်သွားပါပြီ။`,
                  `⏳ **${opponentMention.username}** did not respond within 30 seconds. PvP challenge expired.`
                )
              );
            await challengeMsg.edit({ content: '', embeds: [timeoutEmbed], components: [] }).catch(() => {});
          }
        });

        return;
      }

      // ================= SOLO CANVAS BATTLE =================
      const wild = generateWildEnemy(myStats);
      const { arena, enemySquad } = pickArenaAndEnemy();
      const diffLabel = isEn(user) ? (wild.difficulty.labelEn || wild.difficulty.label) : wild.difficulty.label;

      const myUnits = buildBattleUnits(myStats.team, myStats.battleLevel, 1.0);
      const enemyUnits = buildBattleUnits(wild.team, wild.wildLevel, wild.difficulty.powerScale);
      const sim = simulateBattle(myUnits, enemyUnits);
      const finalFrame = sim.frames[sim.frames.length - 1];
      const playerWon = sim.winner === 'A';

      let bonusText = '';
      let finalColor = '#E74C3C';
      let finalFooter = '';

      if (playerWon) {
        const baseExp = Math.floor(Math.random() * 26) + 30;
        const gainedExp = baseExp + wild.difficulty.bonusExp;
        const expRes = addBattleExpReward(user, gainedExp);
        updateQuestProgress(user, 'battleWin', 1);

        const crateRes = tryDropBattleCrate(user, wild.difficulty.crateChance);
        await user.save();

        const bLevel = user.battleLevel || 1;
        finalColor = '#2ECC71';
        finalFooter = L(
          user,
          `🏆 ${sim.totalTurns} ကျော့မြောက်တွင် အနိုင်ရရှိပါပြီ! | +${gainedExp} Battle EXP (${user.battleExp}/${bLevel * 100})`,
          `🏆 Victory in ${sim.totalTurns} turns! | +${gainedExp} Battle EXP (${user.battleExp}/${bLevel * 100})`
        );

        if (crateRes.dropped) {
          bonusText += L(
            user,
            `\n${CRATE_EMOJI} \`${CRATE_CODE}\` **+1** သိမ်းပိုက်ရရှိပါတယ်! *(ယနေ့ Limit: ${crateRes.dailyCount}/${DAILY_BATTLE_CRATE_LIMIT})*`,
            `\n${CRATE_EMOJI} Won \`${CRATE_CODE}\` **+1**! *(Daily limit: ${crateRes.dailyCount}/${DAILY_BATTLE_CRATE_LIMIT})*`
          );
        }
        if (expRes.levelUpText) {
          bonusText += expRes.levelUpText;
        }
      } else {
        const loseExp = 8 + Math.floor(wild.difficulty.bonusExp / 5);
        const expRes = addBattleExpReward(user, loseExp);
        await user.save();

        const bLevel = user.battleLevel || 1;
        finalFooter = L(
          user,
          `💀 ${sim.totalTurns} ကျော့မြောက်တွင် ရှုံးနိမ့်သွားပါပြီ | +${loseExp} Battle EXP (${user.battleExp}/${bLevel * 100})`,
          `💀 Defeated in ${sim.totalTurns} turns | +${loseExp} Battle EXP (${user.battleExp}/${bLevel * 100})`
        );
        if (expRes.levelUpText) {
          bonusText += expRes.levelUpText;
        }
      }

      const leftTitle = `🛡️ ${message.author.username}'s Team`;
      const rightTitle = `${enemySquad}`;
      const leftRoster = formatCompactRoster(myUnits, myStats.battleLevel);
      const rightRoster = formatCompactRoster(enemyUnits, wild.wildLevel);

      const startBuf = await renderBattleCard(myUnits, enemyUnits);
      const startFile = new AttachmentBuilder(startBuf, { name: 'battle-start.png' });
      const startEmbed = buildCardEmbed({
        color: wild.difficulty.color,
        authorName: `${message.author.username} goes into battle!`,
        authorIcon: message.author.displayAvatarURL(),
        description: `**${arena}** • ${diffLabel}`,
        leftTitle,
        leftRoster,
        rightTitle,
        rightRoster,
        imageFileName: 'battle-start.png',
        footerText: L(user, '⚔️ တိုက်ပွဲ တိုက်ခိုက်နေပါသည်...', '⚔️ Battle in progress...'),
      });

      const msg = await message.reply({ embeds: [startEmbed], files: [startFile] });

      (async () => {
        const [, finalBuf] = await Promise.all([
          sleep(1300),
          renderBattleCard(finalFrame.teamA, finalFrame.teamB),
        ]);

        const finalFile = new AttachmentBuilder(finalBuf, { name: 'battle-final.png' });
        const finalEmbed = buildCardEmbed({
          color: finalColor,
          authorName: `${message.author.username} goes into battle!`,
          authorIcon: message.author.displayAvatarURL(),
          description: `**${arena}** • ${diffLabel}${bonusText}`,
          leftTitle,
          leftRoster,
          rightTitle,
          rightRoster,
          imageFileName: 'battle-final.png',
          footerText: finalFooter,
        });

        await msg.edit({ embeds: [finalEmbed], files: [finalFile], attachments: [] }).catch(() => {});
      })().catch((err) => console.error('Battle Canvas Edit Error:', err));
    },
  },
];