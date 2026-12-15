const { collection: zooCollection } = require('../../utils/zoo/rules');
const zooCatalog = require('../../data/zoo/catalog');
const { animalEmoji } = require('../../utils/zoo/discord-emoji');
const { EmbedBuilder } = require('discord.js');
const { COLORS, fmt, bar, tabs, openMenu } = require('../../utils/ui');
const ANIMALS = require('../../data/animals');
const { User, getUser } = require('../../models/User');
const { getOrCreateProfile } = require('../../models/Profile');
const { findRing } = require('../../data/rings');
const { L } = require('../../utils/i18n');
const { getLuck,signed } = require('../../utils/luck');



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
  if (!targetDbUser || targetDbUser.isBanned || targetDbUser.isHiddenTop) return null;

  const targetLevel = Math.max(1, Number(targetDbUser.level ?? 1) || 1);
  const targetExp = Math.max(0, Number(targetDbUser.exp ?? 0) || 0);

  const higherCount = await User.countDocuments({
    isBanned: { $ne: true },
    isHiddenTop: { $ne: true },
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

const PROFILE_TABS = [
  { value: 'overview', label: 'Overview', emoji: '🪪' },
  { value: 'collection', label: 'Collection', emoji: '🐾' },
  { value: 'battle', label: 'Battle', emoji: '⚔️' },
  { value: 'marriage', label: 'Marriage', emoji: '💍' },
];

function buildProfileEmbed({ targetUser, targetDbUser: u, profileDoc: p, partnerName, ktopRankNumber, luck, viewerUser: viewer, view, client }) {
  const tr = (mm, en) => L(viewer, mm, en);
  const embed = new EmbedBuilder()
    .setColor(/^#[0-9a-f]{6}$/i.test(p.color || '') ? p.color : COLORS.purple)
    .setAuthor({ name: `KEO • ${targetUser.username}`, iconURL: targetUser.displayAvatarURL() })
    .setThumbnail(targetUser.displayAvatarURL({ size: 256 }))
    .setFooter({ text: `KEO PROFILE • ${view.toUpperCase()} • Snapshot` });
  const title = PROFILE_TABS.find(t => t.value === view);
  embed.setTitle(`${title.emoji} ${targetUser.username} • ${title.label}`);
  const field = (name, value, inline = true) => ({ name, value: String(value || '—').slice(0, 1024), inline });
  const ring = resolveRingInfo(p, u, partnerName, viewer);
  const zoo = u.zooV2?.version === 2 ? u.zooV2 : null;
  const collection = zoo && zooCollection({ ...zoo, discoveries: zoo.discoveries ?? {} });
  if (view === 'overview') {
    const { level, exp, neededExp } = buildLevelInfo(u, p);
    embed.setDescription(`${p.title ? `✦ **${p.title}**\n` : ''}${p.bio || tr('Bio မရှိသေးပါ။', 'No bio set yet.')}\n\n${ring.marriageText}`.slice(0, 4096));
    embed.addFields(field('🏆 Level Rank', formatKtopRankDisplay(ktopRankNumber, viewer)), field('⭐ Level', `**${level}**`), field('✨ XP Progress', `${bar(exp, neededExp)} **${Math.floor(Math.min(1, exp / neededExp) * 100)}%**\n\`${fmt(exp)} / ${fmt(neededExp)} XP\``, false));
    embed.addFields(field('🍀 Luck', signed(luck.net)));
    if (collection?.title) embed.addFields(field('🏅 Collector', collection.title));
    if (zoo?.titles?.length) embed.addFields(field('🏆 Tournament', zoo.titles.join(' · ')));
    if (p.bannerUrl && /^https?:\/\//i.test(p.bannerUrl)) { try { embed.setImage(p.bannerUrl); } catch (_) {} }
  } else if (view === 'collection') {
    if (zoo) {
      const owned = Object.values(zoo.owned ?? {});
      const total = owned.reduce((sum, quantity) => sum + quantity, 0);
      embed.setColor(COLORS.animals).addFields(field('🐾 Animals', fmt(total)),
        field('🌿 Owned species', owned.length), field('📖 Collection', `${collection.count}/150`),
        field('✨ Progress', `${bar(collection.count, 150)} ${Math.round(collection.count / 150 * 100)}%`, false),
        field('🏅 Badges', (p.badges || []).join(' ') || tr('Badge မရှိသေးပါ။', 'No badges yet.'), false));
      return embed;
    }
    const owned = ANIMALS.filter(a => Number(u.zoo?.[a.name]) > 0);
    const unlocked = new Set([...(u.collectedAnimals || []), ...owned.map(a => a.id)]);
    const count = ANIMALS.filter(a => unlocked.has(a.id)).length;
    const total = owned.reduce((sum, a) => sum + Number(u.zoo[a.name]), 0);
    embed.setColor(COLORS.animals).addFields(field('🐾 Animals', fmt(total)), field('🌿 Owned species', `${owned.length}/${ANIMALS.length}`), field('📖 Collection', `${count}/${ANIMALS.length}`), field('✨ Progress', `${bar(count, ANIMALS.length)} ${Math.round(count / ANIMALS.length * 100)}%`, false), field('🏅 Badges', (p.badges || []).join(' ') || tr('Badge မရှိသေးပါ။', 'No badges yet.'), false));
  } else if (view === 'battle') {
    const level = Math.max(1, Number(u.battleLevel) || 1), xp = Number(u.battleExp) || 0;
    const team = (zoo?.team ?? u.battleTeam ?? []).slice(0, 3).map(id => {
      const animal = zoo ? zooCatalog.byId[id.split(':').length === 3 ? id.split(':')[1] : id] : ANIMALS.find(a => a.id === id);
      return animal ? `${zoo ? animalEmoji(client, animal.id) : animal.emoji} **${id}**` : id;
    });
    embed.setColor(COLORS.battle).addFields(field('⚔️ Battle Level', `**${level}**`), field('✨ Battle XP', `${fmt(xp)}/${fmt(level * 100)}`), field('Progress', bar(xp, level * 100), false), field('🛡️ Team', team.join(' • ') || tr('Team မရှိသေးပါ။', 'No team set yet.'), false));
  } else {
    embed.setColor(COLORS.marriage).addFields(field('❤️ Relationship', ring.marriageText, false), field('💍 Ring', ring.ringOnlyText), field('📅 Marriage Date', ring.marriageDateText));
  }
  return embed;
}

module.exports = [
  {
    names: ['p', 'profile', 'kprofile'],
    async execute(message, args, user) {
      const targetUser = message.mentions.users.first() || message.author;
      const targetDbUser = targetUser.id === message.author.id ? user : await getUser(targetUser.id, targetUser.username);
      const profileDoc = await getOrCreateProfile(targetUser.id, targetUser.username);
      const [partnerName, ktopRankNumber, luck] = await Promise.all([resolvePartnerName(targetDbUser, profileDoc, message.client), resolveKtopRankNumber(targetDbUser), getLuck(targetUser.id)]);
      const render = view => ({ embeds: [buildProfileEmbed({ targetUser, targetDbUser, profileDoc, partnerName, ktopRankNumber, luck, viewerUser: user, view, client: message.client })], components: [tabs('kp', PROFILE_TABS, view)] });
      return openMenu(message, user, 'overview', render, i => {
        if (!i.isButton() || !i.customId.startsWith('kp:')) return null;
        const view = i.customId.slice(3);
        return PROFILE_TABS.some(t => t.value === view) ? view : null;
      }, { key: 'profile' });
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