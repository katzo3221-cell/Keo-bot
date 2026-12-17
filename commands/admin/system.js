const { EmbedBuilder } = require('discord.js');
const { User } = require('../../models/User');
const { isOwner } = require('../../utils/helpers');
const { resolveAdminTarget } = require('../../utils/adminHelper');
const { CRATE_CODE, CRATE_EMOJI } = require('../../data/shopItems');
const { RINGS } = require('../../data/rings');
const ANIMALS = require('../../data/animals');
const { L } = require('../../utils/i18n');

function formatUptime(ms) {
  const totalSec = Math.floor(ms / 1000);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${d}d ${h}h ${m}m ${s}s`;
}

module.exports = [
  // ၁။ ကစားသမား Data အသေးစိတ် စစ်ဆေးခြင်း (Kcheck <@user/ID>)
  {
    names: ['check', 'inspect', 'userinfo'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        return message.reply(
          L(user, '🚫 ဒီ Command ကို Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 This command is for Bot Owners only.')
        );
      }

      const target = await resolveAdminTarget(message, args[0] || message.author.id);
      if (!target) {
        return message.reply(
          L(user, '❌ အသုံးပြုပုံ: `Kcheck <@user/ID>`', '❌ Usage: `Kcheck <@user/ID>`')
        );
      }

      const u = target.dbUser;
      const ringInfo = u.marriedRing ? RINGS.find((r) => r.id === u.marriedRing) : null;
      const ringText = u.marriedTo
        ? `${ringInfo ? `\`${ringInfo.code}\` ${ringInfo.emoji}` : '💍'} <@${u.marriedTo}>`
        : L(user, 'မရှိ', 'None');

      const flags = [];
      if (u.isBanned) flags.push('🚫 Banned');
      if (u.isHiddenTop) flags.push('🙈 HiddenTop');
      if (u.amvLocked) flags.push('🛡️ AMV Locked');
      const statusText = flags.length > 0 ? flags.join(' • ') : L(user, '✅ ပုံမှန်', '✅ Normal');

      const embed = new EmbedBuilder()
        .setColor(u.isBanned ? '#E74C3C' : '#5865F2')
        .setTitle(`🔍 Inspect: ${target.username}`)
        .setDescription(`**User ID:** \`${target.id}\` | **Lang:** \`${u.lang || 'mm'}\` | **Status:** ${statusText}`)
        .addFields(
          {
            name: L(user, '💰 ငွေကြေး & Crate', '💰 Economy & Crates'),
            value:
              `💰 **${(u.balance || 0).toLocaleString()} coins**\n` +
              `\`${CRATE_CODE}\` ${CRATE_EMOJI} **×${(u.boxes || 0).toLocaleString()}**`,
            inline: true,
          },
          {
            name: L(user, '🏅 Levels', '🏅 Levels'),
            value:
              `Profile: **Lv.${u.level || 1}** \`(${(u.exp || 0).toLocaleString()} EXP)\`\n` +
              `Battle: **Lv.${u.battleLevel || 1}** \`(${(u.battleExp || 0).toLocaleString()} EXP)\``,
            inline: true,
          },
          {
            name: L(user, '🦁 Zoo & Collection', '🦁 Zoo & Collection'),
            value:
              `Zoo: **${(u.zooValue || 0).toLocaleString()} coins** \`(${(u.zooCount || 0).toLocaleString()})\`\n` +
              `Dex: **${u.collectedCount || 0} / ${ANIMALS.length}**`,
            inline: true,
          },
          {
            name: L(user, '⚔️ Battle Team & Marriage', '⚔️ Battle Team & Marriage'),
            value:
              `Team: ${(u.battleTeam || []).length > 0 ? u.battleTeam.map((id) => `\`${id}\``).join(', ') : L(user, 'မရှိ', 'None')}\n` +
              `Marriage: ${ringText}`,
            inline: false,
          }
        )
        .setTimestamp();

      return message.reply({ embeds: [embed] });
    },
  },

  // ၂။ Bot အခြေအနေ နှင့် စီးပွားရေး စာရင်းချုပ် (Kbotstats / Kstats)
  {
    names: ['botstats', 'stats'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        return message.reply(
          L(user, '🚫 ဒီ Command ကို Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 This command is for Bot Owners only.')
        );
      }

      const [totalUsers, bannedUsers, ecoAgg] = await Promise.all([
        User.countDocuments({}),
        User.countDocuments({ isBanned: true }),
        User.aggregate([{ $group: { _id: null, totalCoins: { $sum: '$balance' }, totalCrates: { $sum: '$boxes' } } }]),
      ]);

      const totalCoins = ecoAgg[0]?.totalCoins || 0;
      const totalCrates = ecoAgg[0]?.totalCrates || 0;
      const memMB = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
      const guildsCount = message.client.guilds.cache.size;
      const ping = Math.round(message.client.ws.ping);

      const embed = new EmbedBuilder()
        .setColor('#2ECC71')
        .setTitle(L(user, '📊 Keo Bot စနစ် အခြေအနေ (Bot Stats)', '📊 Keo Bot System Stats'))
        .addFields(
          {
            name: L(user, '🌐 Servers & Users', '🌐 Servers & Users'),
            value:
              `Servers: **${guildsCount.toLocaleString()}**\n` +
              `Users: **${totalUsers.toLocaleString()}** *(Banned: ${bannedUsers})*`,
            inline: true,
          },
          {
            name: L(user, '💰 စုစုပေါင်း Economy', '💰 Total Economy'),
            value:
              `Coins: **${totalCoins.toLocaleString()}**\n` +
              `\`${CRATE_CODE}\` ${CRATE_EMOJI}: **${totalCrates.toLocaleString()}**`,
            inline: true,
          },
          {
            name: L(user, '⚙️ System', '⚙️ System'),
            value:
              `Ping: **${ping}ms** | RAM: **${memMB} MB**\n` +
              `Uptime: **${formatUptime(message.client.uptime || 0)}**`,
            inline: false,
          }
        )
        .setTimestamp();

      return message.reply({ embeds: [embed] });
    },
  },

  // ၃။ Bot ဝင်ရောက်နေသော Server စာရင်း (Kservers / Kguilds)
  {
    names: ['servers', 'guilds', 'serverlist'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        return message.reply(
          L(user, '🚫 ဒီ Command ကို Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 This command is for Bot Owners only.')
        );
      }

      const guilds = [...message.client.guilds.cache.values()].sort(
        (a, b) => (b.memberCount || 0) - (a.memberCount || 0)
      );

      const lines = guilds.slice(0, 25).map(
        (g, idx) =>
          `**${idx + 1}.** **${g.name}** — 👥 \`${(g.memberCount || 0).toLocaleString()}\` • ID: \`${g.id}\``
      );

      const extraNote =
        guilds.length > 25
          ? L(
              user,
              `\n*...နှင့် အခြား Server ${guilds.length - 25} ခု*`,
              `\n*...and ${guilds.length - 25} more server(s)*`
            )
          : '';

      const embed = new EmbedBuilder()
        .setColor('#3498DB')
        .setTitle(
          L(
            user,
            `🌐 Bot ဝင်ထားသော Server များ (စုစုပေါင်း ${guilds.length} ခု)`,
            `🌐 Connected Servers (Total: ${guilds.length})`
          )
        )
        .setDescription((lines.join('\n') || L(user, 'မရှိပါ', 'None')) + extraNote)
        .setTimestamp();

      return message.reply({ embeds: [embed] });
    },
  },

  // ၄။ Admin Command လမ်းညွှန် (Kadminhelp / Kahelp)
  {
    names: ['adminhelp', 'ahelp'],
    async execute(message, args, user) {
      if (!isOwner(message.author.id)) {
        return message.reply(
          L(user, '🚫 ဒီ Command ကို Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', '🚫 This command is for Bot Owners only.')
        );
      }

      const embed = new EmbedBuilder()
        .setColor('#E67E22')
        .setTitle(L(user, '🛡️ Keo Bot Admin Command လမ်းညွှန်', '🛡️ Keo Bot Admin Commands'))
        .addFields(
          {
            name: L(user, '💰 Economy & Items', '💰 Economy & Items'),
            value:
              '`Kaddcoin <@user/ID> <amount>`\n' +
              '`Kremovecoin <@user/ID> <amount>`\n' +
              '`Ksetcoin <@user/ID> <amount>`\n' +
              '`Kaddcrate <@user/ID> <count>`\n' +
              '`Kaddanimal <@user/ID> <animalId> [qty]`\n' +
              '`Kadditem <@user/ID> <011-037>`\n' +
              '`Kaddring <@user/ID> <041-045> [qty]`\n' +
              '`Ksetlvl <@user/ID> <profile|battle> <1-999>`',
          },
          {
            name: L(user, '🔨 Moderation', '🔨 Moderation'),
            value:
              '`Kban <@user/ID>` | `Kunban <@user/ID>`\n' +
              '`Khidetop <@user/ID>` | `Kunhidetop <@user/ID>`\n' +
              '`Kunamv <@user/ID>` | `Kunlockgame <@user/ID>`\n' +
              '`Kresetuser <@user/ID> confirm`',
          },
          {
            name: L(user, '⚙️ System', '⚙️ System'),
            value: '`Kcheck <@user/ID>` | `Kbotstats` | `Kservers` | `Kadminhelp`',
          }
        );

      return message.reply({ embeds: [embed] });
    },
  },
];