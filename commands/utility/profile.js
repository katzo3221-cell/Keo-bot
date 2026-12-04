const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  MessageFlags,
} = require('discord.js');
const { getUser } = require('../../models/User');
const { getOrCreateProfile } = require('../../models/Profile');
const { findRing } = require('../../data/rings');
const { L } = require('../../utils/i18n');

const EPHEMERAL_FLAG = MessageFlags?.Ephemeral ?? 64;

function resolveRingInfo(profileDoc, targetDbUser, viewerUser) {
  const rawRingRef =
    profileDoc?.ringId ||
    profileDoc?.ringCode ||
    profileDoc?.ringName ||
    targetDbUser?.ringId ||
    targetDbUser?.ringCode ||
    targetDbUser?.ringName ||
    '';

  const matched = findRing(rawRingRef);
  const partner = (
    profileDoc?.partnerName ||
    targetDbUser?.partnerName ||
    targetDbUser?.partner ||
    ''
  ).trim();

  if (!matched && !rawRingRef && !partner) {
    return {
      ringOnlyText: L(viewerUser, '💍 *လက်စွပ် မရှိသေးပါ*', '💍 *No ring*'),
      marriageText: L(viewerUser, '*Partner မရှိသေးပါ*', '*Single*'),
    };
  }

  const ringEmoji = matched?.emoji || '💍';
  const ringLabel = matched
    ? L(viewerUser, `${matched.mmName} (${matched.name})`, matched.name)
    : String(rawRingRef).trim() || L(viewerUser, 'လက်စွပ်', 'Ring');

  const ringOnlyText =
    matched || rawRingRef
      ? `${ringEmoji} **${ringLabel}**`
      : L(viewerUser, '💍 *လက်စွပ် မရှိသေးပါ*', '💍 *No ring*');

  const marriageText = partner
    ? `${ringEmoji} **${ringLabel}** • ❤️ **${partner}**`
    : ringOnlyText;

  return { ringOnlyText, marriageText };
}

function buildLevelInfo(xp = 0) {
  const safeXp = Math.max(0, Number(xp) || 0);
  const level = Math.floor(Math.sqrt(safeXp / 100)) + 1;
  const currentLevelXp = (level - 1) * (level - 1) * 100;
  const nextLevelXp = level * level * 100;
  const progress = Math.max(
    0,
    Math.min(1, (safeXp - currentLevelXp) / Math.max(1, nextLevelXp - currentLevelXp))
  );
  const filled = Math.round(progress * 10);
  const bar = '▰'.repeat(filled) + '▱'.repeat(10 - filled);
  return { level, safeXp, nextLevelXp, bar };
}

function formatWinRate(stats) {
  const played = Number(stats?.gamesPlayed || 0);
  const won = Number(stats?.gamesWon || 0);
  if (played <= 0) return '0%';
  return `${Math.round((won / played) * 100)}%`;
}

function buildProfileEmbed({ targetUser, targetDbUser, profileDoc, viewerUser, view = 'overview' }) {
  const { ringOnlyText, marriageText } = resolveRingInfo(profileDoc, targetDbUser, viewerUser);
  const bioText =
    (profileDoc.bio || '').trim() ||
    L(viewerUser, '*About me မရှိသေးပါ*', '*No bio set yet.*');
  const titleText = (profileDoc.title || '').trim();
  const balance = Number(targetDbUser?.balance ?? 0);
  const { level, safeXp, nextLevelXp, bar } = buildLevelInfo(
    targetDbUser?.xp ?? profileDoc.xp ?? 0
  );
  const stats = profileDoc.stats || {};

  const embed = new EmbedBuilder()
    .setColor(profileDoc.color || '#7C5CFF')
    .setAuthor({
      name: `${targetUser.username} (@${targetUser.username})`,
      iconURL: targetUser.displayAvatarURL(),
    })
    .setThumbnail(targetUser.displayAvatarURL({ size: 256 }));

  if (profileDoc.bannerUrl) {
    embed.setImage(profileDoc.bannerUrl);
  }

  if (view === 'stats') {
    embed
      .setTitle(L(viewerUser, `📊 ${targetUser.username} ၏ Stats`, `📊 ${targetUser.username}'s Stats`))
      .setDescription(`${marriageText}${titleText ? ` • *${titleText}*` : ''}`)
      .addFields(
        {
          name: L(viewerUser, '🎲 ကစားခဲ့သောပွဲ', '🎲 Games Played'),
          value: `**${Number(stats.gamesPlayed || 0).toLocaleString()}**`,
          inline: true,
        },
        {
          name: L(viewerUser, '🏆 အနိုင်ရပွဲ', '🏆 Games Won'),
          value: `**${Number(stats.gamesWon || 0).toLocaleString()}**`,
          inline: true,
        },
        {
          name: L(viewerUser, '📈 Win Rate', '📈 Win Rate'),
          value: `**${formatWinRate(stats)}**`,
          inline: true,
        },
        {
          name: L(viewerUser, '💸 စုစုပေါင်းလောင်းကြေး', '💸 Total Wagered'),
          value: `**${Number(stats.totalWagered || 0).toLocaleString()}**`,
          inline: true,
        },
        {
          name: L(viewerUser, '🔥 အကြီးဆုံးနိုင်ပွဲ', '🔥 Biggest Win'),
          value: `**${Number(stats.biggestWin || 0).toLocaleString()}**`,
          inline: true,
        },
        {
          name: L(viewerUser, '✨ Drops / Wishes', '✨ Drops / Wishes'),
          value: `**${Number(stats.drops || 0)} / ${Number(stats.wishes || 0)}**`,
          inline: true,
        }
      );
  } else if (view === 'collection') {
    const teamText =
      Array.isArray(profileDoc.teamPreview) && profileDoc.teamPreview.length
        ? profileDoc.teamPreview.slice(0, 3).join(' • ')
        : L(viewerUser, '*Team မသတ်မှတ်ရသေးပါ*', '*No team set yet.*');

    const badgesText =
      Array.isArray(profileDoc.badges) && profileDoc.badges.length
        ? profileDoc.badges.join(' ')
        : L(viewerUser, '*Badge မရှိသေးပါ*', '*No badges yet.*');

    embed
      .setTitle(
        L(
          viewerUser,
          `🎒 ${targetUser.username} ၏ Collection`,
          `🎒 ${targetUser.username}'s Collection`
        )
      )
      .setDescription(`${marriageText}\n\n**${L(viewerUser, '🛡️ My Team', '🛡️ My Team')}**\n${teamText}`)
      .addFields(
        { name: L(viewerUser, '💍 Ring', '💍 Ring'), value: ringOnlyText, inline: true },
        { name: L(viewerUser, '🏅 Badges', '🏅 Badges'), value: badgesText, inline: false }
      );
  } else {
    embed
      .setTitle(titleText ? `${targetUser.username} • ${titleText}` : `${targetUser.username}`)
      .setDescription(
        `**${L(viewerUser, 'About Me', 'About Me')}**\n${bioText}\n\n${marriageText}`
      )
      .addFields(
        {
          name: L(viewerUser, '💰 Balance', '💰 Balance'),
          value: `**${balance.toLocaleString()} coins**`,
          inline: true,
        },
        {
          name: L(viewerUser, '⭐ Level', '⭐ Level'),
          value: `**Lv. ${level}**`,
          inline: true,
        },
        {
          name: L(viewerUser, '📊 Win Rate', '📊 Win Rate'),
          value: `**${formatWinRate(stats)}**`,
          inline: true,
        },
        {
          name: L(viewerUser, '✨ XP Progress', '✨ XP Progress'),
          value: `${bar}\n\`${safeXp.toLocaleString()} / ${nextLevelXp.toLocaleString()} XP\``,
          inline: false,
        }
      );
  }

  return embed;
}

function buildProfileComponents(targetUserId, viewerUser, activeView = 'overview') {
  const rowButtons = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`kp_view_overview_${targetUserId}`)
      .setLabel(L(viewerUser, 'Overview', 'Overview'))
      .setStyle(activeView === 'overview' ? ButtonStyle.Primary : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`kp_view_stats_${targetUserId}`)
      .setLabel(L(viewerUser, 'Stats', 'Stats'))
      .setStyle(activeView === 'stats' ? ButtonStyle.Primary : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`kp_view_collection_${targetUserId}`)
      .setLabel(L(viewerUser, 'Collection', 'Collection'))
      .setStyle(activeView === 'collection' ? ButtonStyle.Primary : ButtonStyle.Secondary)
  );

  const rowMenu = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`kp_menu_${targetUserId}`)
      .setPlaceholder(L(viewerUser, 'Profile Menu ရွေးချယ်ရန်...', 'Select Profile Section...'))
      .addOptions(
        {
          label: 'Overview',
          description: L(viewerUser, 'Bio, Ring/Partner, Balance နှင့် Level', 'Bio, Ring/Partner, Balance & Level'),
          value: 'overview',
          emoji: '🪪',
        },
        {
          label: 'Stats',
          description: L(viewerUser, 'ပွဲအရေအတွက်၊ Win Rate နှင့် အမြတ်', 'Games, Win Rate & Biggest Win'),
          value: 'stats',
          emoji: '📊',
        },
        {
          label: 'Collection',
          description: L(viewerUser, 'Ring, Team နှင့် Badges', 'Ring, Team & Badges'),
          value: 'collection',
          emoji: '🎒',
        }
      )
  );

  return [rowButtons, rowMenu];
}

module.exports = [
  {
    names: ['p', 'profile', 'kprofile'],
    async execute(message, args, user) {
      const targetUser = message.mentions.users.first() || message.author;
      const targetDbUser = await getUser(targetUser.id, targetUser.username);
      const profileDoc = await getOrCreateProfile(targetUser.id, targetUser.username);

      let currentView = 'overview';

      const msg = await message.reply({
        embeds: [
          buildProfileEmbed({
            targetUser,
            targetDbUser,
            profileDoc,
            viewerUser: user,
            view: currentView,
          }),
        ],
        components: buildProfileComponents(targetUser.id, user, currentView),
      });

      const collector = msg.createMessageComponentCollector({ idle: 60000 });

      collector.on('collect', async (i) => {
        try {
          if (i.user.id !== message.author.id) {
            return i.reply({
              content: L(
                user,
                '❌ ဒီ Profile Menu ကို command ခေါ်သူသာ အသုံးပြုနိုင်ပါတယ်။',
                '❌ Only the command sender can switch profile tabs.'
              ),
              flags: EPHEMERAL_FLAG,
            });
          }

          if (i.isButton()) {
            const parts = i.customId.split('_');
            currentView = parts[2] || 'overview';
          } else if (i.isStringSelectMenu()) {
            currentView = i.values?.[0] || 'overview';
          }

          const freshDbUser = await getUser(targetUser.id, targetUser.username);
          const freshProfile = await getOrCreateProfile(targetUser.id, targetUser.username);

          await i.update({
            embeds: [
              buildProfileEmbed({
                targetUser,
                targetDbUser: freshDbUser,
                profileDoc: freshProfile,
                viewerUser: user,
                view: currentView,
              }),
            ],
            components: buildProfileComponents(targetUser.id, user, currentView),
          });
        } catch (err) {
          console.error('Profile collector error:', err);
        }
      });

      collector.on('end', async () => {
        await msg.edit({ components: [] }).catch(() => {});
      });
    },
  },
  {
    names: ['setbio', 'ksetbio'],
    async execute(message, args, user) {
      const bio = args.join(' ').trim();
      if (!bio) {
        return message.reply(
          L(user, '❌ ဥပမာ — `Ksetbio Keo bot player`', '❌ Example — `Ksetbio Keo bot player`')
        );
      }
      if (bio.length > 240) {
        return message.reply(
          L(user, '❌ Bio ကို 240 characters အတွင်းသာ ထည့်ပါ။', '❌ Bio must be 240 characters or fewer.')
        );
      }

      const profileDoc = await getOrCreateProfile(message.author.id, message.author.username);
      profileDoc.bio = bio;
      await profileDoc.save();

      return message.reply(
        L(user, '✅ Bio ကို ပြောင်းလဲသိမ်းဆည်းပြီးပါပြီ!', '✅ Profile bio updated!')
      );
    },
  },
  {
    names: ['settitle', 'ksettitle'],
    async execute(message, args, user) {
      const title = args.join(' ').trim();
      if (!title) {
        return message.reply(
          L(user, '❌ ဥပမာ — `Ksettitle Lucky Spinner`', '❌ Example — `Ksettitle Lucky Spinner`')
        );
      }
      if (title.length > 60) {
        return message.reply(
          L(user, '❌ Title ကို 60 characters အတွင်းသာ ထည့်ပါ။', '❌ Title must be 60 characters or fewer.')
        );
      }

      const profileDoc = await getOrCreateProfile(message.author.id, message.author.username);
      profileDoc.title = title;
      await profileDoc.save();

      return message.reply(
        L(user, '✅ Title ကို ပြောင်းလဲသိမ်းဆည်းပြီးပါပြီ!', '✅ Profile title updated!')
      );
    },
  },
];