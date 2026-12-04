const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  MessageFlags,
} = require('discord.js');
const { User, getUser } = require('../../models/User');
const { getOrCreateProfile } = require('../../models/Profile');
const { findRing } = require('../../data/rings');
const { L } = require('../../utils/i18n');

const EPHEMERAL_FLAG = MessageFlags?.Ephemeral ?? 64;

async function resolvePartnerName(targetDbUser, profileDoc, client) {
  const directName = (
    targetDbUser?.marriedToName ||
    profileDoc?.partnerName ||
    ''
  ).trim();
  if (directName) return directName;

  const partnerId = (
    targetDbUser?.marriedTo ||
    profileDoc?.partnerId ||
    ''
  ).trim();
  if (!partnerId) return '';

  if (client) {
    const cached = client.users.cache.get(partnerId);
    if (cached?.username) return cached.username;
    try {
      const fetched = await client.users.fetch(partnerId);
      if (fetched?.username) return fetched.username;
    } catch (_) {}
  }

  return '';
}

function formatMarriageDate(marriedAt, viewerUser) {
  if (!marriedAt) return L(viewerUser, '*—*', '*—*');
  const dateObj = marriedAt instanceof Date ? marriedAt : new Date(marriedAt);
  if (Number.isNaN(dateObj.getTime())) return L(viewerUser, '*—*', '*—*');

  const locale = viewerUser?.lang === 'en' ? 'en-US' : 'en-GB';
  const formatted = dateObj.toLocaleDateString(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
  return `📅 **${formatted}**`;
}

function formatMarriageDuration(marriedAt, viewerUser) {
  if (!marriedAt) return null;
  const start = marriedAt instanceof Date ? marriedAt : new Date(marriedAt);
  if (Number.isNaN(start.getTime())) return null;

  const diffMs = Math.max(0, Date.now() - start.getTime());
  const totalMinutes = Math.floor(diffMs / 60000);
  const totalHours = Math.floor(totalMinutes / 60);
  const totalDays = Math.floor(totalHours / 24);

  if (totalDays >= 365) {
    const years = Math.floor(totalDays / 365);
    const remDays = totalDays % 365;
    return remDays > 0
      ? L(viewerUser, `⏳ **${years} နှစ် ${remDays} ရက်**`, `⏳ **${years}y ${remDays}d**`)
      : L(viewerUser, `⏳ **${years} နှစ်**`, `⏳ **${years}y**`);
  }

  if (totalDays >= 30) {
    const months = Math.floor(totalDays / 30);
    const remDays = totalDays % 30;
    return remDays > 0
      ? L(viewerUser, `⏳ **${months} လ ${remDays} ရက်**`, `⏳ **${months}mo ${remDays}d**`)
      : L(viewerUser, `⏳ **${months} လ**`, `⏳ **${months}mo**`);
  }

  if (totalDays >= 1) {
    const remHours = totalHours % 24;
    return remHours > 0
      ? L(viewerUser, `⏳ **${totalDays} ရက် ${remHours} နာရီ**`, `⏳ **${totalDays}d ${remHours}h**`)
      : L(viewerUser, `⏳ **${totalDays} ရက်**`, `⏳ **${totalDays}d**`);
  }

  if (totalHours >= 1) {
    return L(viewerUser, `⏳ **${totalHours} နာရီ**`, `⏳ **${totalHours}h**`);
  }

  return L(viewerUser, `⏳ **${Math.max(1, totalMinutes)} မိနစ်**`, `⏳ **${Math.max(1, totalMinutes)}m**`);
}

function resolveRingInfo(profileDoc, targetDbUser, partnerName, viewerUser) {
  const rawRingRef =
    targetDbUser?.marriedRing ||
    profileDoc?.ringId ||
    profileDoc?.ringCode ||
    profileDoc?.ringName ||
    '';

  const matched = findRing(rawRingRef);
  const partner = (partnerName || '').trim();
  const marriageDateText = formatMarriageDate(targetDbUser?.marriedAt, viewerUser);
  const durationText = formatMarriageDuration(targetDbUser?.marriedAt, viewerUser);
  const isMarried = Boolean(
    targetDbUser?.marriedTo || partner || matched || rawRingRef || targetDbUser?.marriedAt
  );

  if (!isMarried) {
    return {
      ringOnlyText: L(viewerUser, '💍 *လက်စွပ် မရှိသေးပါ*', '💍 *No ring*'),
      marriageText: L(viewerUser, '*Partner မရှိသေးပါ*', '*Single*'),
      marriageDateText: L(viewerUser, '*—*', '*—*'),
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

  const partnerDisplay = partner
    ? `❤️ **${partner}**`
    : L(viewerUser, '*Partner မရှိသေးပါ*', '*Single*');

  const baseParts = [];
  if (matched || rawRingRef) baseParts.push(ringOnlyText);
  baseParts.push(partnerDisplay);
  if (durationText) baseParts.push(durationText);

  const marriageText = baseParts.join(' • ');

  return { ringOnlyText, marriageText, marriageDateText };
}

async function resolveKtopRankNumber(targetDbUser) {
  if (!targetDbUser || targetDbUser.isBanned) return null;

  const targetLevel = Math.max(1, Number(targetDbUser.level ?? 1) || 1);
  const targetExp = Math.max(0, Number(targetDbUser.exp ?? 0) || 0);

  const higherCount = await User.countDocuments({
    isBanned: { $ne: true },
    $or: [
      { level: { $gt: targetLevel } },
      { level: targetLevel, exp: { $gt: targetExp } },
    ],
  });

  return higherCount + 1;
}

function formatKtopRankDisplay(rankNumber, viewerUser) {
  if (!rankNumber) return L(viewerUser, '*—*', '*—*');
  if (rankNumber === 1) return '🥇 **#1**';
  if (rankNumber === 2) return '🥈 **#2**';
  if (rankNumber === 3) return '🥉 **#3**';
  return `🏅 **#${rankNumber.toLocaleString()}**`;
}

function buildLevelInfo(targetDbUser, profileDoc) {
  const level = Math.max(1, Number(targetDbUser?.level ?? 1) || 1);
  const exp = Math.max(0, Number(targetDbUser?.exp ?? profileDoc?.xp ?? 0) || 0);
  const neededExp = level * 150;
  const progress = Math.max(0, Math.min(1, exp / Math.max(1, neededExp)));
  const filled = Math.round(progress * 10);
  const bar = '▰'.repeat(filled) + '▱'.repeat(10 - filled);
  return { level, exp, neededExp, bar };
}

function buildProfileEmbed({
  targetUser,
  targetDbUser,
  profileDoc,
  partnerName,
  ktopRankNumber,
  viewerUser,
  view = 'overview',
}) {
  const { ringOnlyText, marriageText, marriageDateText } = resolveRingInfo(
    profileDoc,
    targetDbUser,
    partnerName,
    viewerUser
  );
  const bioText =
    (profileDoc.bio || '').trim() ||
    L(viewerUser, '*About me မရှိသေးပါ*', '*No bio set yet.*');
  const titleText = (profileDoc.title || '').trim();
  const { level, exp, neededExp, bar } = buildLevelInfo(targetDbUser, profileDoc);
  const rankDisplay = formatKtopRankDisplay(ktopRankNumber, viewerUser);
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
          name: L(viewerUser, '📅 Marriage Date', '📅 Marriage Date'),
          value: marriageDateText,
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
      Array.isArray(targetDbUser?.battleTeam) && targetDbUser.battleTeam.length
        ? targetDbUser.battleTeam.slice(0, 3).join(' • ')
        : Array.isArray(profileDoc.teamPreview) && profileDoc.teamPreview.length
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
        { name: L(viewerUser, '📅 Marriage Date', '📅 Marriage Date'), value: marriageDateText, inline: true },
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
          name: L(viewerUser, '🏆 Rank', '🏆 Rank'),
          value: rankDisplay,
          inline: true,
        },
        {
          name: L(viewerUser, '⭐ Level', '⭐ Level'),
          value: `**Lv. ${level}**`,
          inline: true,
        },
        {
          name: L(viewerUser, '📅 Marriage Date', '📅 Marriage Date'),
          value: marriageDateText,
          inline: true,
        },
        {
          name: L(viewerUser, '✨ XP Progress', '✨ XP Progress'),
          value: `${bar}\n\`${exp.toLocaleString()} / ${neededExp.toLocaleString()} XP\``,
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
          description: L(viewerUser, 'Bio, Ring/Partner, Rank နှင့် Level', 'Bio, Ring/Partner, Rank & Level'),
          value: 'overview',
          emoji: '🪪',
        },
        {
          label: 'Stats',
          description: L(viewerUser, 'ပွဲအရေအတွက်၊ Marriage Date နှင့် အမြတ်', 'Games, Marriage Date & Biggest Win'),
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
      const [partnerName, ktopRankNumber] = await Promise.all([
        resolvePartnerName(targetDbUser, profileDoc, message.client),
        resolveKtopRankNumber(targetDbUser),
      ]);

      let currentView = 'overview';

      const msg = await message.reply({
        embeds: [
          buildProfileEmbed({
            targetUser,
            targetDbUser,
            profileDoc,
            partnerName,
            ktopRankNumber,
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
          const [freshPartnerName, freshRankNumber] = await Promise.all([
            resolvePartnerName(freshDbUser, freshProfile, message.client),
            resolveKtopRankNumber(freshDbUser),
          ]);

          await i.update({
            embeds: [
              buildProfileEmbed({
                targetUser,
                targetDbUser: freshDbUser,
                profileDoc: freshProfile,
                partnerName: freshPartnerName,
                ktopRankNumber: freshRankNumber,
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