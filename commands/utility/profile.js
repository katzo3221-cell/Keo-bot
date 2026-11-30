const { EmbedBuilder } = require('discord.js');
const {
  getUser,
  DAILY_PROFILE_EXP_LIMIT,
  DAILY_BATTLE_CRATE_LIMIT,
} = require('../../models/User');
const ANIMALS = require('../../data/animals');
const { RINGS } = require('../../data/rings');
const { CRATE_CODE, CRATE_EMOJI } = require('../../data/shopItems');
const { getTodayMyanmarDate } = require('../../utils/helpers');
const { L } = require('../../utils/i18n');

function buildProgressBar(current, max, size = 10) {
  const ratio = max > 0 ? Math.min(1, Math.max(0, current / max)) : 0;
  const filled = Math.round(ratio * size);
  return '🟦'.repeat(filled) + '⬜'.repeat(size - filled);
}

function formatRemaining(ms, user) {
  if (ms <= 0) return L(user, '✅ အဆင်သင့်ဖြစ်ပြီ', '✅ Ready');
  const totalSec = Math.ceil(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `⏳ **${h}h ${m}m ${s}s**`;
  if (m > 0) return `⏳ **${m}m ${s}s**`;
  return `⏳ **${s}s**`;
}

module.exports = [
  // ၁။ Profile နှင့် Level ကြည့်ခြင်း (Kprofile [@user] / Kp / Klvl / Klevel)
  {
    names: ['profile', 'p', 'lvl', 'level'],
    async execute(message, args, user) {
      const targetDiscord = message.mentions.users.first() || message.author;
      if (targetDiscord.bot) {
        return message.reply(
          L(user, '❌ Bot များ၏ Profile ကို ကြည့်၍ မရပါ။', '❌ You cannot view a bot profile.')
        );
      }

      const targetUser =
        targetDiscord.id === message.author.id
          ? user
          : await getUser(targetDiscord.id, targetDiscord.username);

      const todayStr = getTodayMyanmarDate();
      const profileLvl = targetUser.level || 1;
      const profileExp = targetUser.exp || 0;
      const profileNeeded = profileLvl * 150;
      const dailyExpUsed =
        targetUser.dailyProfileExpDate === todayStr ? targetUser.dailyProfileExpCount || 0 : 0;

      const battleLvl = targetUser.battleLevel || 1;
      const battleExp = targetUser.battleExp || 0;
      const battleNeeded = battleLvl * 100;

      const totalSpecies = ANIMALS.length;
      const colCount = targetUser.collectedCount || (targetUser.collectedAnimals || []).length;

      // လက်ထပ်ထားပါက လက်စွပ်အရောင်ကို Profile Border Color အဖြစ် သုံးမည်
      const ringInfo = targetUser.marriedRing
        ? RINGS.find((r) => r.id === targetUser.marriedRing)
        : null;
      const borderColor = targetUser.marriedTo && ringInfo ? ringInfo.color : '#5865F2';

      let marriageValue = L(user, '💔 တစ်ကိုယ်တည်း (Single)', '💔 Single');
      if (targetUser.marriedTo) {
        const ringDisplay = ringInfo ? `\`${ringInfo.code}\` ${ringInfo.emoji}` : '💍';
        const dateStr = targetUser.marriedAt
          ? new Date(targetUser.marriedAt).toLocaleDateString('en-GB')
          : '';
        marriageValue =
          `${ringDisplay} <@${targetUser.marriedTo}>` +
          (dateStr ? `\n📅 \`${dateStr}\`` : '');
      }

      const embed = new EmbedBuilder()
        .setColor(borderColor)
        .setAuthor({
          name: L(user, `${targetDiscord.username} ၏ Profile`, `${targetDiscord.username}'s Profile`),
          iconURL: targetDiscord.displayAvatarURL({ size: 256 }),
        })
        .setThumbnail(targetDiscord.displayAvatarURL({ size: 256 }))
        .addFields(
          {
            name: L(user, `🏅 Profile Level — Lv.${profileLvl}`, `🏅 Profile Level — Lv.${profileLvl}`),
            value:
              `${buildProgressBar(profileExp, profileNeeded)} \`${profileExp.toLocaleString()}/${profileNeeded.toLocaleString()} EXP\`\n` +
              L(
                user,
                `*(ယနေ့ EXP: ${dailyExpUsed.toLocaleString()}/${DAILY_PROFILE_EXP_LIMIT.toLocaleString()})*`,
                `*(Today EXP: ${dailyExpUsed.toLocaleString()}/${DAILY_PROFILE_EXP_LIMIT.toLocaleString()})*`
              ),
            inline: false,
          },
          {
            name: `⚔️ Battle Level — Lv.${battleLvl}`,
            value: `${buildProgressBar(battleExp, battleNeeded)} \`${battleExp.toLocaleString()}/${battleNeeded.toLocaleString()} EXP\``,
            inline: false,
          },
          {
            name: L(user, '💰 ငွေကြေး နှင့် Crate', '💰 Wallet & Crates'),
            value:
              `💰 **${(targetUser.balance || 0).toLocaleString()} coins**\n` +
              `\`${CRATE_CODE}\` ${CRATE_EMOJI} **×${(targetUser.boxes || 0).toLocaleString()}**`,
            inline: true,
          },
          {
            name: L(user, '🦁 တိရစ္ဆာန်ရုံ & Collection', '🦁 Zoo & Collection'),
            value:
              `💰 **${(targetUser.zooValue || 0).toLocaleString()} coins**\n` +
              `📖 **${colCount} / ${totalSpecies}** \`(${Math.round((colCount / totalSpecies) * 100)}%)\``,
            inline: true,
          },
          {
            name: L(user, '💍 လက်ထပ်မှု အခြေအနေ', '💍 Marriage'),
            value: marriageValue,
            inline: false,
          }
        )
        .setFooter({
          text: L(
            user,
            `🔥 Daily Streak: ${targetUser.dailyStreak || 0} ရက်`,
            `🔥 Daily Streak: ${targetUser.dailyStreak || 0} days`
          ),
        });

      return message.reply({ embeds: [embed] });
    },
  },

  // ၂။ Cooldown နှင့် Daily Limits စစ်ဆေးခြင်း (Kcd / Kcooldown / Klimits)
  {
    names: ['cd', 'cooldown', 'cooldowns', 'limits'],
    async execute(message, args, user) {
      const now = Date.now();
      const todayStr = getTodayMyanmarDate();

      const dailyRem = 24 * 60 * 60 * 1000 - (now - (user.lastDaily || 0));
      const workRem = 30 * 60 * 1000 - (now - (user.lastWork || 0));

      const dailyExpUsed =
        user.dailyProfileExpDate === todayStr ? user.dailyProfileExpCount || 0 : 0;
      const dailyHuntItemUsed =
        user.dailyHuntItemDate === todayStr ? user.dailyHuntItemCount || 0 : 0;
      const dailyBattleCrateUsed =
        user.dailyBattleCrateDate === todayStr ? user.dailyBattleCrateCount || 0 : 0;

      const embed = new EmbedBuilder()
        .setColor('#3498DB')
        .setTitle(
          L(
            user,
            `⏱️ ${message.author.username} ၏ Cooldown & နေ့စဉ် Limit များ`,
            `⏱️ ${message.author.username}'s Cooldowns & Daily Limits`
          )
        )
        .addFields(
          {
            name: L(user, '⏳ Command Cooldowns', '⏳ Command Cooldowns'),
            value:
              `• \`Kdaily\`: ${formatRemaining(dailyRem, user)}\n` +
              `• \`Kwork\`: ${formatRemaining(workRem, user)}`,
            inline: false,
          },
          {
            name: L(user, '📊 နေ့စဉ် ကန့်သတ်ချက်များ (Myanmar Time Reset)', '📊 Daily Limits (Myanmar Time Reset)'),
            value:
              L(
                user,
                `• ✨ Profile EXP: **${dailyExpUsed.toLocaleString()} / ${DAILY_PROFILE_EXP_LIMIT.toLocaleString()}**\n` +
                `• 🎒 Hunt Item Drop: **${dailyHuntItemUsed} / 3**\n` +
                `• ${CRATE_EMOJI} Battle Crate Drop: **${dailyBattleCrateUsed} / ${DAILY_BATTLE_CRATE_LIMIT}**`,
                `• ✨ Profile EXP: **${dailyExpUsed.toLocaleString()} / ${DAILY_PROFILE_EXP_LIMIT.toLocaleString()}**\n` +
                `• 🎒 Hunt Item Drop: **${dailyHuntItemUsed} / 3**\n` +
                `• ${CRATE_EMOJI} Battle Crate Drop: **${dailyBattleCrateUsed} / ${DAILY_BATTLE_CRATE_LIMIT}**`
              ),
            inline: false,
          }
        );

      return message.reply({ embeds: [embed] });
    },
  },

  // ၃။ Avatar ပုံကြည့်ခြင်း (Kavatar [@user] / Kav / Kpfp)
  {
    names: ['avater', 'avatar', 'av', 'pfp'],
    async execute(message, args, user) {
      const target = message.mentions.users.first() || message.author;
      const avatarUrl = target.displayAvatarURL({ size: 1024, extension: 'png' });

      const embed = new EmbedBuilder()
        .setColor('#5865F2')
        .setTitle(L(user, `🖼️ ${target.username} ၏ Avatar`, `🖼️ ${target.username}'s Avatar`))
        .setImage(avatarUrl);

      return message.reply({ embeds: [embed] });
    },
  },
];