const { bridge: legacyDrain } = require('../../utils/legacyDrain');
const { isAuthorized, authorizationRequired } = require('../../utils/authorization');
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');
const { User, getUser } = require('../../models/User');
const { lockPlayers } = require('../../utils/playerLocks');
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
      if (!isAuthorized(targetUser)) return message.reply(authorizationRequired(user));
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

        const collector = legacyDrain.createCollector(proposalMsg, { time: 60000 });
        let handled = false;

        legacyDrain.on(collector, 'collect', async (i) => {
          let unlock = null;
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

              await i.deferUpdate();
              unlock = lockPlayers([message.author.id,target.id]);
              if (!unlock) return await i.editReply({content:L(user,'⏳ ကစားသူတစ်ဦး အလုပ်များနေပါသည်။','⏳ A player is busy.'),embeds:[],components:[]});
              const outcome = await User.db.transaction(async session => {
                const a = await User.findOne({userId:message.author.id}).session(session);
                const b = await User.findOne({userId:target.id}).session(session);
                if (!a || !b || a.isBanned || b.isBanned) return null;
                const n = Number(a.rings?.[ring.id] || 0);
                const upgrade = a.marriedTo === target.id && b.marriedTo === message.author.id;
                if (n < 1 || (!upgrade && (a.marriedTo || b.marriedTo)) || upgrade !== isUpgrade) return null;
                if (upgrade) {
                  const current = RINGS.find(r => r.id === a.marriedRing);
                  if (current && ring.rank <= current.rank) return null;
                }
                if (n === 1) delete a.rings[ring.id]; else a.rings[ring.id] = n - 1;
                a.markModified('rings');
                const date = upgrade && a.marriedAt ? a.marriedAt : new Date();
                Object.assign(a,{marriedTo:target.id,marriedToName:target.username,marriedRing:ring.id,marriedAt:date});
                Object.assign(b,{marriedTo:message.author.id,marriedToName:message.author.username,marriedRing:ring.id,marriedAt:date});
                await a.save({session}); await b.save({session});
                return {upgrade};
              });
              if (!outcome) return await i.editReply({content:L(user,'❌ လက်စွပ် သို့မဟုတ် လက်ထပ်မှု အခြေအနေ ပြောင်းလဲနေပါသည်။','❌ Ring or relationship status changed. Proposal cancelled.'),embeds:[],components:[]});
              const freshIsUpgrade = outcome.upgrade;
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

              return await i.editReply({ content: '', embeds: [successEmbed], components: [] });
            }
          } catch (err) {
            console.error('Marry Collect Error:', err);
            await proposalMsg.edit({content:L(user,'⚠️ လက်ထပ်မှု အတည်မပြုနိုင်ပါ။','⚠️ Relationship update could not be confirmed.'),embeds:[],components:[]}).catch(()=>{});
          } finally { if (unlock) unlock(); }
        });

        legacyDrain.on(collector, 'end', async (_, reason) => {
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
      const lockedMessage = L(user, '🔒 မတော်တဆ ကွာရှင်းမှုကာကွယ်ရန် Divorce Command ကို ပိတ်ထားပါသည်။ ပြန်ဖွင့်ရန် Bot Owner ထံ ဆက်သွယ်ပါ။', '🔒 Divorce protection is enabled for this account. Contact the bot owner to unlock it.');
      if (user.divorceLocked === true) return message.reply(lockedMessage);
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
      const collector = legacyDrain.createCollector(msg, { time: 30000 });
      let handled = false;

      legacyDrain.on(collector, 'collect', async (i) => {
          let unlock = null;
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

            await i.deferUpdate();
            const oldPartnerId = user.marriedTo;
            unlock = lockPlayers([message.author.id,oldPartnerId]);
            if (!unlock) return await i.editReply({content:L(user,'⏳ ကစားသူတစ်ဦး အလုပ်များနေပါသည်။','⏳ A player is busy.'),embeds:[],components:[]});
            const changed = await User.db.transaction(async session => {
              const a = await User.findOne({userId:message.author.id}).session(session);
              const b = await User.findOne({userId:oldPartnerId}).session(session);
              if (!a || a.isBanned || a.marriedTo !== oldPartnerId) return false;
              if (a.divorceLocked === true) return 'locked';
              const clear = {marriedTo:null,marriedToName:null,marriedRing:null,marriedAt:null};
              Object.assign(a,clear); await a.save({session});
              if (b && b.marriedTo === message.author.id) { Object.assign(b,clear); await b.save({session}); }
              return true;
            });
            if (changed === 'locked') return await i.editReply({content:lockedMessage,embeds:[],components:[]});
            if (!changed) return await i.editReply({content:L(user,'❌ လက်ထပ်မှု အခြေအနေ ပြောင်းသွားပါသည်။','❌ Relationship changed. Cancelled.'),embeds:[],components:[]});
            return await i.editReply({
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
          await msg.edit({content:L(user,'⚠️ ကွာရှင်းမှု အတည်မပြုနိုင်ပါ။','⚠️ Divorce update could not be confirmed.'),embeds:[],components:[]}).catch(()=>{});
        } finally { if (unlock) unlock(); }
      });

      legacyDrain.on(collector, 'end', async (_, reason) => {
        if (reason === 'time' && !handled) {
          await msg.edit({ components: [] }).catch(() => {});
        }
      });
    },
  },
];