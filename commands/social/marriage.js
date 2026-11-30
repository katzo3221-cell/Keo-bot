const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');
const { getUser } = require('../../models/User');
const { RINGS, findRing } = require('../../data/rings');
const { L } = require('../../utils/i18n');

const EPHEMERAL_FLAG = MessageFlags?.Ephemeral ?? 64;

// တစ်ချိန်တည်း လက်ထပ်ခွင့်တောင်းမှု ထပ်မဖြစ်စေရန် ထိန်းချုပ်ခြင်း
const pendingProposals = new Set();

module.exports = [
  // ၁။ လက်ထပ်ခွင့်တောင်းခြင်း & လက်စွပ် Upgrade တင်ခြင်း (Kmarry @user <041-045>)
  {
    names: ['marry', 'propose'],
    async execute(message, args, user) {
      const target = message.mentions.users.first();
      const ringArg = args.find((a) => !a.startsWith('<@'));

      if (!target || !ringArg) {
        const ringIds = RINGS.map((r) => `\`${r.code}\` ${r.emoji}`).join('  ');
        return message.reply(
          L(
            user,
            `💍 အသုံးပြုပုံ — \`Kmarry @user <041-045>\` (ဥပမာ - \`Kmarry @user 041\`)\n${ringIds}\n*(လက်စွပ်မရှိသေးပါက \`Kbuy <ID>\` ဖြင့် အရင်ဝယ်ယူပါ)*`,
            `💍 Usage — \`Kmarry @user <041-045>\` (e.g. \`Kmarry @user 041\`)\n${ringIds}\n*(Buy a ring first with \`Kbuy <ID>\`)*`
          )
        );
      }

      if (target.bot) {
        return message.reply(
          L(user, '❌ Bot များနှင့် လက်ထပ်၍ မရပါ!', '❌ You cannot marry a bot!')
        );
      }
      if (target.id === message.author.id) {
        return message.reply(
          L(user, '❌ ကိုယ့်ကိုယ်ကိုယ် ပြန်လက်ထပ်၍ မရပါ!', '❌ You cannot marry yourself!')
        );
      }

      const ring = findRing(ringArg);
      if (!ring) {
        return message.reply(
          L(
            user,
            '❌ လက်စွပ် ID မမှန်ပါ! (`041`, `042`, `043`, `044`, `045` ထဲမှ တစ်ခုထည့်ပါ)',
            '❌ Invalid ring ID! Choose one of `041`, `042`, `043`, `044`, `045`.'
          )
        );
      }

      const ownedCount = Number((user.rings && user.rings[ring.id]) || 0);
      if (ownedCount < 1) {
        return message.reply(
          L(
            user,
            `❌ သင့် Inventory ထဲမှာ \`${ring.code}\` ${ring.emoji} မရှိသေးပါဘူး!\n\`Kbuy ${ring.code}\` (💵 **${ring.price.toLocaleString()} coins**) ဖြင့် အရင်ဝယ်ယူပြီးမှ လက်ထပ်ခွင့်တောင်းပါ။`,
            `❌ You don't have \`${ring.code}\` ${ring.emoji} in your inventory!\nBuy it first with \`Kbuy ${ring.code}\` (💵 **${ring.price.toLocaleString()} coins**).`
          )
        );
      }

      const targetUser = await getUser(target.id, target.username);
      const isUpgrade =
        user.marriedTo === target.id && targetUser.marriedTo === message.author.id;

      if (isUpgrade) {
        const currentRing = RINGS.find((r) => r.id === user.marriedRing);
        if (currentRing && ring.rank <= currentRing.rank) {
          return message.reply(
            L(
              user,
              `❌ လက်ရှိ \`${currentRing.code}\` ${currentRing.emoji} (Rank ${currentRing.rank}) ထက် ပိုမြင့်သော လက်စွပ်ဖြင့်သာ Upgrade တင်နိုင်ပါသည်!`,
              `❌ You can only upgrade with a ring higher than your current \`${currentRing.code}\` ${currentRing.emoji} (Rank ${currentRing.rank})!`
            )
          );
        }
      } else {
        if (user.marriedTo) {
          return message.reply(
            L(
              user,
              '❌ သင်သည် လက်ထပ်ပြီးသား ဖြစ်နေပါတယ်! တခြားသူနှင့် လက်ထပ်လိုပါက `Kdivorce` အရင်လုပ်ပါ။',
              '❌ You are already married! Use `Kdivorce` first if you want to marry someone else.'
            )
          );
        }
        if (targetUser.marriedTo) {
          return message.reply(
            L(
              user,
              `❌ **${target.username}** သည် တခြားသူနှင့် လက်ထပ်ပြီးသား ဖြစ်နေပါတယ်!`,
              `❌ **${target.username}** is already married to someone else!`
            )
          );
        }
      }

      if (pendingProposals.has(message.author.id) || pendingProposals.has(target.id)) {
        return message.reply(
          L(
            user,
            '⏳ လက်ထပ်ခွင့်တောင်းဆိုမှုတစ်ခု လုပ်ဆောင်နေဆဲ ဖြစ်ပါတယ်! ခဏစောင့်ပေးပါ။',
            '⏳ A marriage proposal is already pending! Please wait a moment.'
          )
        );
      }

      pendingProposals.add(message.author.id);
      pendingProposals.add(target.id);

      try {
        const proposalEmbed = new EmbedBuilder()
          .setColor(ring.color)
          .setTitle(
            isUpgrade
              ? L(
                  user,
                  `✨ လက်စွပ် Upgrade တင်ခြင်း — \`${ring.code}\` ${ring.emoji}`,
                  `✨ Ring Upgrade Proposal — \`${ring.code}\` ${ring.emoji}`
                )
              : L(
                  user,
                  `💍 လက်ထပ်ခွင့်တောင်းဆိုမှု — \`${ring.code}\` ${ring.emoji}`,
                  `💍 Marriage Proposal — \`${ring.code}\` ${ring.emoji}`
                )
          )
          .setDescription(
            isUpgrade
              ? L(
                  user,
                  `**${message.author.username}** က ဇနီး/ခင်ပွန်းဖြစ်သူ <@${target.id}> ကို \`${ring.code}\` ${ring.emoji} သို့ Upgrade တင်ပေးလိုပါတယ်!\n\n<@${target.id}> အနေဖြင့် **၆၀ စက္ကန့်အတွင်း** လက်ခံမလား ရွေးချယ်ပါ —`,
                  `**${message.author.username}** wants to upgrade their marriage ring with <@${target.id}> to \`${ring.code}\` ${ring.emoji}!\n\n<@${target.id}>, respond within **60 seconds** —`
                )
              : L(
                  user,
                  `**${message.author.username}** က <@${target.id}> ကို \`${ring.code}\` ${ring.emoji} ဖြင့် လက်ထပ်ခွင့်တောင်းလိုက်ပါပြီ!\n\n<@${target.id}> အနေဖြင့် **၆၀ စက္ကန့်အတွင်း** လက်ခံမလား၊ ငြင်းပယ်မလား ရွေးချယ်ပါ —`,
                  `**${message.author.username}** proposed to <@${target.id}> with \`${ring.code}\` ${ring.emoji}!\n\n<@${target.id}>, accept or decline within **60 seconds** —`
                )
          )
          .addFields(
            {
              name: L(user, '💍 လက်စွပ်အဆင့်', '💍 Ring Tier'),
              value: `Rank ${ring.rank} — \`${ring.code}\` ${ring.emoji}`,
              inline: true,
            },
            {
              name: L(user, '💵 တန်ဖိုး', '💵 Value'),
              value: `**${ring.price.toLocaleString()} coins**`,
              inline: true,
            }
          )
          .setFooter({
            text: L(
              user,
              'လက်ခံမှသာ Inventory ထဲမှ လက်စွပ် ၁ ကွင်းကို အသုံးပြုပါမည်',
              '1 ring will be consumed from inventory only upon acceptance'
            ),
          });

        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId('marry_accept')
            .setLabel(L(user, '💍 Accept (လက်ခံမည်)', '💍 Accept'))
            .setStyle(ButtonStyle.Success),
          new ButtonBuilder()
            .setCustomId('marry_reject')
            .setLabel(L(user, '❌ Reject (ငြင်းပယ်မည်)', '❌ Reject'))
            .setStyle(ButtonStyle.Danger)
        );

        const proposalMsg = await message.reply({
          content: `<@${target.id}>`,
          embeds: [proposalEmbed],
          components: [row],
        });

        const collector = proposalMsg.createMessageComponentCollector({ time: 60000 });
        let handled = false;

        collector.on('collect', async (i) => {
          try {
            if (handled) {
              return i.deferUpdate().catch(() => {});
            }

            // Reject ခလုတ်ကို တောင်းဆိုသူရော တောင်းဆိုခံရသူပါ ၂ ယောက်လုံး နှိပ်နိုင်မည်
            if (i.customId === 'marry_reject') {
              if (i.user.id !== target.id && i.user.id !== message.author.id) {
                return i.reply({
                  content: L(
                    i.user.id,
                    '❌ ဒီလက်ထပ်ခွင့်တောင်းဆိုမှုက သင့်အတွက် မဟုတ်ပါဘူး!',
                    '❌ This proposal is not for you!'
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
                    ? L(user, '💔 တောင်းဆိုမှုကို ပယ်ဖျက်လိုက်ပါပြီ', '💔 Proposal Cancelled')
                    : L(user, '💔 ငြင်းပယ်လိုက်ပါပြီ', '💔 Proposal Declined')
                )
                .setDescription(
                  isSelfCancel
                    ? L(
                        user,
                        `**${message.author.username}** က လက်ထပ်ခွင့်တောင်းဆိုမှုကို ပြန်လည်ပယ်ဖျက်လိုက်ပါပြီ။\n*(\`${ring.code}\` ${ring.emoji} သည် Inventory ထဲတွင် ပြန်ကျန်နေပါသည်)*`,
                        `**${message.author.username}** cancelled the proposal.\n*(\`${ring.code}\` ${ring.emoji} remains in your inventory)*`
                      )
                    : L(
                        user,
                        `**${target.username}** က **${message.author.username}** ၏ တောင်းဆိုမှုကို ငြင်းပယ်လိုက်ပါပြီ။\n*(\`${ring.code}\` ${ring.emoji} သည် Inventory ထဲတွင် ပြန်ကျန်နေပါသည်)*`,
                        `**${target.username}** declined **${message.author.username}**'s proposal.\n*(\`${ring.code}\` ${ring.emoji} remains in your inventory)*`
                      )
                );
              return i.update({ content: '', embeds: [rejectEmbed], components: [] });
            }

            if (i.user.id !== target.id) {
              return i.reply({
                content: L(
                  i.user.id,
                  '❌ ဒီလက်ထပ်ခွင့်တောင်းဆိုမှုက သင့်အတွက် မဟုတ်ပါဘူး!',
                  '❌ This proposal is not for you!'
                ),
                flags: EPHEMERAL_FLAG,
              });
            }

            if (i.customId === 'marry_accept') {
              handled = true;
              collector.stop('accepted');

              const [freshProposer, freshTarget] = await Promise.all([
                getUser(message.author.id, message.author.username),
                getUser(target.id, target.username),
              ]);

              const freshOwned = Number((freshProposer.rings && freshProposer.rings[ring.id]) || 0);
              if (freshOwned < 1) {
                const errEmbed = new EmbedBuilder()
                  .setColor('#E74C3C')
                  .setDescription(
                    L(
                      user,
                      `❌ **${message.author.username}** ၏ Inventory ထဲတွင် \`${ring.code}\` ${ring.emoji} မရှိတော့ပါ!`,
                      `❌ **${message.author.username}** no longer has \`${ring.code}\` ${ring.emoji} in their inventory!`
                    )
                  );
                return i.update({ content: '', embeds: [errEmbed], components: [] });
              }

              const freshIsUpgrade =
                freshProposer.marriedTo === target.id && freshTarget.marriedTo === message.author.id;

              if (!freshIsUpgrade && (freshProposer.marriedTo || freshTarget.marriedTo)) {
                const errEmbed = new EmbedBuilder()
                  .setColor('#E74C3C')
                  .setDescription(
                    L(
                      user,
                      '❌ ကစားသမားတစ်ဦးသည် လက်ထပ်ပြီးသား ဖြစ်သွားသဖြင့် လုပ်ဆောင်ချက် ပျက်ပြယ်သွားပါပြီ။',
                      '❌ Cancelled because one player is already married.'
                    )
                  );
                return i.update({ content: '', embeds: [errEmbed], components: [] });
              }

              // Rollback အတွက် မူလအခြေအနေ မှတ်ထားခြင်း
              const prevProposerState = {
                marriedTo: freshProposer.marriedTo,
                marriedToName: freshProposer.marriedToName,
                marriedRing: freshProposer.marriedRing,
                marriedAt: freshProposer.marriedAt,
                ringCount: freshOwned,
              };

              freshProposer.rings = freshProposer.rings || {};
              const remaining = freshOwned - 1;
              if (remaining > 0) {
                freshProposer.rings[ring.id] = remaining;
              } else {
                delete freshProposer.rings[ring.id];
              }
              freshProposer.markModified('rings');

              const marriedDate =
                freshIsUpgrade && freshProposer.marriedAt ? freshProposer.marriedAt : new Date();

              freshProposer.marriedTo = target.id;
              freshProposer.marriedToName = target.username;
              freshProposer.marriedRing = ring.id;
              freshProposer.marriedAt = marriedDate;

              freshTarget.marriedTo = message.author.id;
              freshTarget.marriedToName = message.author.username;
              freshTarget.marriedRing = ring.id;
              freshTarget.marriedAt = marriedDate;

              await freshProposer.save();
              try {
                await freshTarget.save();
              } catch (saveErr) {
                freshProposer.marriedTo = prevProposerState.marriedTo;
                freshProposer.marriedToName = prevProposerState.marriedToName;
                freshProposer.marriedRing = prevProposerState.marriedRing;
                freshProposer.marriedAt = prevProposerState.marriedAt;
                freshProposer.rings[ring.id] = prevProposerState.ringCount;
                freshProposer.markModified('rings');
                await freshProposer.save().catch(() => {});
                throw saveErr;
              }

              const successEmbed = new EmbedBuilder()
                .setColor(ring.color)
                .setTitle(
                  freshIsUpgrade
                    ? L(user, '✨ လက်စွပ် Upgrade အောင်မြင်ပါပြီ!', '✨ Ring Upgrade Successful!')
                    : L(user, '🎊 ဂုဏ်ယူပါတယ်! လက်ထပ်ပွဲ အောင်မြင်ပါပြီ!', '🎊 Congratulations! You Are Now Married!')
                )
                .setDescription(
                  freshIsUpgrade
                    ? L(
                        user,
                        `<@${message.author.id}> နှင့် <@${target.id}> တို့၏ လက်စွပ်သည် \`${ring.code}\` ${ring.emoji} သို့ အဆင့်တက်သွားပါပြီ!\n🎨 \`Kprofile\` ဘေးဘောင်အရောင်လည်း ပြောင်းလဲသွားပါပြီ!`,
                        `<@${message.author.id}> and <@${target.id}> upgraded their ring to \`${ring.code}\` ${ring.emoji}!\n🎨 Your \`Kprofile\` border color has been updated!`
                      )
                    : L(
                        user,
                        `<@${message.author.id}> နှင့် <@${target.id}> တို့သည် \`${ring.code}\` ${ring.emoji} ဖြင့် တရားဝင် လက်ထပ်လိုက်ကြပါပြီ!\n🎨 နှစ်ဦးလုံး၏ \`Kprofile\` တွင် လက်စွပ်နှင့် အထူး Border Color ပေါ်နေပါပြီ!`,
                        `<@${message.author.id}> and <@${target.id}> are now officially married with \`${ring.code}\` ${ring.emoji}!\n🎨 Both \`Kprofile\` cards now show the ring and special border color!`
                      )
                );

              return i.update({ content: '', embeds: [successEmbed], components: [] });
            }
          } catch (err) {
            console.error('Marry Collect Error:', err);
          }
        });

        collector.on('end', async (_, reason) => {
          pendingProposals.delete(message.author.id);
          pendingProposals.delete(target.id);

          if (reason === 'time' && !handled) {
            const timeoutEmbed = new EmbedBuilder()
              .setColor('#95A5A6')
              .setDescription(
                L(
                  user,
                  `⏳ **${target.username}** မှ ၆၀ စက္ကန့်အတွင်း ပြန်လည်ဖြေကြားခြင်း မရှိသဖြင့် တောင်းဆိုမှု ပျက်ပြယ်သွားပါပြီ။\n*(လက်စွပ်သည် Inventory ထဲတွင် ပြန်ကျန်နေပါသည်)*`,
                  `⏳ **${target.username}** did not respond within 60 seconds. Proposal expired.\n*(Your ring remains in your inventory)*`
                )
              );
            await proposalMsg.edit({ content: '', embeds: [timeoutEmbed], components: [] }).catch(() => {});
          }
        });
      } catch (err) {
        pendingProposals.delete(message.author.id);
        pendingProposals.delete(target.id);
        throw err;
      }
    },
  },

  // ၂။ ကွာရှင်းခြင်း (Kdivorce)
  {
    names: ['divorce'],
    async execute(message, args, user) {
      if (!user.marriedTo) {
        return message.reply(
          L(user, '💔 သင်သည် လက်ထပ်ထားခြင်း မရှိပါဘူး!', '💔 You are not married!')
        );
      }

      const currentRing = RINGS.find((r) => r.id === user.marriedRing);
      const ringLabel = currentRing ? `\`${currentRing.code}\` ${currentRing.emoji}` : '💍';

      const confirmEmbed = new EmbedBuilder()
        .setColor('#E74C3C')
        .setTitle(L(user, '💔 ကွာရှင်းရန် အတည်ပြုပါ', '💔 Confirm Divorce'))
        .setDescription(
          L(
            user,
            `<@${user.marriedTo}> နှင့် ကွာရှင်းမှာ သေချာပါသလား?\n⚠️ ကွာရှင်းလိုက်ပါက နှစ်ဦးလုံး၏ Profile မှ ${ringLabel} နှင့် အထူး Border Color များ ပျောက်သွားမည်ဖြစ်ပြီး **လက်စွပ်ပြန်မအမ်းပါ**။`,
            `Are you sure you want to divorce <@${user.marriedTo}>?\n⚠️ Both profiles will lose ${ringLabel} and the special border color. **Rings are not refunded.**`
          )
        );

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('divorce_confirm')
          .setLabel(L(user, '💔 ကွာရှင်းမည် (Confirm)', '💔 Confirm Divorce'))
          .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
          .setCustomId('divorce_cancel')
          .setLabel(L(user, '❌ မလုပ်တော့ပါ (Cancel)', '❌ Cancel'))
          .setStyle(ButtonStyle.Secondary)
      );

      const msg = await message.reply({ embeds: [confirmEmbed], components: [row] });
      const collector = msg.createMessageComponentCollector({ time: 30000 });
      let handled = false;

      collector.on('collect', async (i) => {
        try {
          if (i.user.id !== message.author.id) {
            return i.reply({
              content: L(
                i.user.id,
                '❌ ဒါက သင့်ရဲ့ Command မဟုတ်ပါဘူး!',
                '❌ This is not your command!'
              ),
              flags: EPHEMERAL_FLAG,
            });
          }
          if (handled) return;
          handled = true;

          if (i.customId === 'divorce_cancel') {
            collector.stop('cancelled');
            return i.update({
              embeds: [
                new EmbedBuilder()
                  .setColor('#2ECC71')
                  .setDescription(
                    L(user, '✅ ကွာရှင်းခြင်းကို ပယ်ဖျက်လိုက်ပါပြီ။', '✅ Divorce cancelled.')
                  ),
              ],
              components: [],
            });
          }

          if (i.customId === 'divorce_confirm') {
            collector.stop('confirmed');

            const freshUser = await getUser(message.author.id, message.author.username);
            if (!freshUser.marriedTo) {
              return i.update({
                embeds: [
                  new EmbedBuilder()
                    .setColor('#95A5A6')
                    .setDescription(
                      L(user, '💔 သင်သည် ကွာရှင်းပြီးသား ဖြစ်နေပါသည်။', '💔 You are already divorced.')
                    ),
                ],
                components: [],
              });
            }

            const oldPartnerId = freshUser.marriedTo;
            const partnerUser = await getUser(oldPartnerId, freshUser.marriedToName || 'Unknown');

            freshUser.marriedTo = null;
            freshUser.marriedToName = null;
            freshUser.marriedRing = null;
            freshUser.marriedAt = null;
            await freshUser.save();

            if (partnerUser.marriedTo === message.author.id) {
              partnerUser.marriedTo = null;
              partnerUser.marriedToName = null;
              partnerUser.marriedRing = null;
              partnerUser.marriedAt = null;
              await partnerUser.save();
            }

            return i.update({
              embeds: [
                new EmbedBuilder()
                  .setColor('#95A5A6')
                  .setTitle(L(user, '💔 ကွာရှင်းပြီးစီးပါပြီ', '💔 Divorced'))
                  .setDescription(
                    L(
                      user,
                      `<@${message.author.id}> နှင့် <@${oldPartnerId}> တို့သည် တရားဝင် ကွာရှင်းလိုက်ကြပါပြီ။`,
                      `<@${message.author.id}> and <@${oldPartnerId}> are now officially divorced.`
                    )
                  ),
              ],
              components: [],
            });
          }
        } catch (err) {
          console.error('Divorce Collect Error:', err);
        }
      });

      collector.on('end', async (_, reason) => {
        if (reason === 'time' && !handled) {
          await msg.edit({ components: [] }).catch(() => {});
        }
      });
    },
  },
];