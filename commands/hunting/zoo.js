const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');
const ANIMALS = require('../../data/animals');
const { findAnimal } = require('../../utils/helpers');
const {
  RANKS,
  getAnimalMeta,
  syncCollection,
  syncZooStats,
  syncBattleTeam,
} = require('../../utils/huntingHelper');
const { L } = require('../../utils/i18n');

const EPHEMERAL_FLAG = MessageFlags?.Ephemeral ?? 64;

const ZOO_RANK_CODES = {
  Common: 'C',
  Uncommon: 'U',
  Rare: 'R',
  'Super Rare': 'SR',
  Epic: 'E',
  'Ultra Epic': 'UE',
  Legendary: 'L',
  Mythical: 'M',
  Divine: 'DV',
  Celestial: 'CL',
};

const RANK_ALIASES = {
  c: '(Common)',
  com: '(Common)',
  common: '(Common)',

  u: '(Uncommon)',
  uc: '(Uncommon)',
  uncom: '(Uncommon)',
  uncommon: '(Uncommon)',

  r: '(Rare)',
  rare: '(Rare)',

  sr: '(Super Rare)',
  srare: '(Super Rare)',
  superrare: '(Super Rare)',

  e: '(Epic)',
  epic: '(Epic)',

  ue: '(Ultra Epic)',
  uepic: '(Ultra Epic)',
  ultraepic: '(Ultra Epic)',

  l: '(Legendary)',
  leg: '(Legendary)',
  legend: '(Legendary)',
  legendary: '(Legendary)',

  m: '(Mythical)',
  myth: '(Mythical)',
  mythic: '(Mythical)',
  mythical: '(Mythical)',

  d: '(Divine)',
  dv: '(Divine)',
  div: '(Divine)',
  divine: '(Divine)',

  cl: '(Celestial)',
  cel: '(Celestial)',
  celestial: '(Celestial)',
};

function resolveRankTag(rawArgs) {
  if (!rawArgs || rawArgs.length === 0) return null;

  const filtered = rawArgs
    .map((a) => a.toLowerCase().trim())
    .filter((a) => a && a !== 'rank' && a !== 'all');

  if (filtered.length === 0) return null;

  const normalized = filtered.join('').replace(/[\s._-]+/g, '');
  return RANK_ALIASES[normalized] || null;
}

module.exports = [
  // ၁။ တိရစ္ဆာန်ရုံ ကြည့်ခြင်း (Kzoo / Kz / Kzoo id / Kzooid)
  {
    names: ['zoo', 'z', 'zooid'],
    async execute(message, args, user, commandName) {
      const zooData = user.zoo || {};
      const hasAnimals = ANIMALS.some((a) => (Number(zooData[a.name]) || 0) > 0);

      if (!hasAnimals) {
        return message.reply(
          L(
            user,
            '🌿 သင့်တိရစ္ဆာန်ရုံထဲမှာ ဘာမှ မရှိသေးပါဘူး။ `Kh` ရိုက်ပြီး ဖမ်းကြည့်ပါ!',
            '🌿 Your zoo is empty! Type `Kh` to start hunting!'
          )
        );
      }

      let showIds = commandName === 'zooid' || ['id', 'ids', 'list'].includes(args[0]?.toLowerCase());
      let page = 0;

      const buildZooView = () => {
        let totalValue = 0;
        let totalAnimals = 0;
        const rankTotals = {};
        const rankLines = [];

        for (const rankInfo of RANKS) {
          const rankTag = `(${rankInfo.name})`;
          const rankCode = ZOO_RANK_CODES[rankInfo.name] || rankInfo.name;
          let rankSum = 0;

          for (const a of ANIMALS) {
            if (!a.name.endsWith(rankTag)) continue;
            const count = Number(zooData[a.name]) || 0;
            if (count > 0) {
              rankSum += count;
              totalAnimals += count;
              totalValue += a.price * count;
            }
          }
          rankTotals[rankCode] = rankSum;
        }

        const ranksOrder = showIds ? [...RANKS].reverse() : RANKS;

        for (const rankInfo of ranksOrder) {
          const rankTag = `(${rankInfo.name})`;
          const rankCode = ZOO_RANK_CODES[rankInfo.name] || rankInfo.name;
          const tagPad = `[${rankCode}]`.padEnd(4, ' ');
          const ownedInRank = ANIMALS.filter(
            (a) => a.name.endsWith(rankTag) && (Number(zooData[a.name]) || 0) > 0
          );

          if (ownedInRank.length > 0) {
            const listText = ownedInRank
              .map((a) => {
                const count = Number(zooData[a.name]) || 0;
                return showIds
                  ? `${a.emoji}\`${a.id}\`\`${count}\``
                  : `${a.emoji}\`${count}\``;
              })
              .join(' ');

            rankLines.push(`\`${tagPad}\` ${listText}`);
          }
        }

        const summaryText = [...RANKS]
          .reverse()
          .map((r) => {
            const code = ZOO_RANK_CODES[r.name] || r.name;
            return `${code}-${rankTotals[code] || 0}`;
          })
          .join(', ');

        const footerStats =
          `\n\n**Zoo Value:** \`${totalValue.toLocaleString()} coins\` \`(${totalAnimals.toLocaleString()})\`\n` +
          `\`\`\`\n${summaryText}\n\`\`\``;

        const maxBodyLen = 3800 - footerStats.length;
        const pages = [];
        let currentLines = [];
        let currentLen = 0;

        for (const line of rankLines) {
          if (currentLen + line.length + 1 > maxBodyLen && currentLines.length > 0) {
            pages.push(currentLines.join('\n'));
            currentLines = [line];
            currentLen = line.length;
          } else {
            currentLines.push(line);
            currentLen += line.length + 1;
          }
        }
        if (currentLines.length > 0) {
          pages.push(currentLines.join('\n'));
        }

        const totalPages = Math.max(1, pages.length);
        if (page >= totalPages) page = totalPages - 1;
        if (page < 0) page = 0;

        const pageNote = totalPages > 1 ? ` • ${page + 1}/${totalPages}` : '';

        const embed = new EmbedBuilder()
          .setColor(showIds ? '#3498DB' : '#2B2D31')
          .setTitle(`🌿 ${message.author.username}'s zoo!${showIds ? ' (IDs)' : ''}${pageNote}`)
          .setDescription(`${pages[page]}${footerStats}`)
          .setFooter({
            text: showIds
              ? 'Kteam <id1> [id2] [id3] | Ksell <id/rank/all>'
              : 'Kzoo id | Kteam <id1> [id2] [id3] | Ksell <rank/all>',
          });

        const buttons = [
          new ButtonBuilder()
            .setCustomId('zoo_toggle_id')
            .setLabel(
              showIds
                ? L(user, '🐾 အကျဉ်းကြည့်ရန်', '🐾 Compact View')
                : L(user, '🆔 ID များကြည့်ရန်', '🆔 Show IDs')
            )
            .setStyle(showIds ? ButtonStyle.Secondary : ButtonStyle.Primary),
        ];

        if (totalPages > 1) {
          buttons.push(
            new ButtonBuilder()
              .setCustomId('zoo_prev')
              .setLabel(L(user, '◀️ ရှေ့', '◀️ Prev'))
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(page === 0),
            new ButtonBuilder()
              .setCustomId('zoo_next')
              .setLabel(L(user, 'နောက် ▶️', 'Next ▶️'))
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(page === totalPages - 1)
          );
        }

        const row = new ActionRowBuilder().addComponents(buttons);
        return { embed, row };
      };

      const initial = buildZooView();
      const zooMsg = await message.reply({
        embeds: [initial.embed],
        components: [initial.row],
      });

      const collector = zooMsg.createMessageComponentCollector({ time: 60000 });

      collector.on('collect', async (i) => {
        try {
          if (i.user.id !== message.author.id) {
            return i.reply({
              content: L(
                i.user.id,
                '❌ ဒါက သင့်ရဲ့ တိရစ္ဆာန်ရုံ မဟုတ်ပါဘူး!',
                '❌ This is not your zoo!'
              ),
              flags: EPHEMERAL_FLAG,
            });
          }

          if (i.customId === 'zoo_toggle_id') {
            showIds = !showIds;
            page = 0;
          } else if (i.customId === 'zoo_prev') {
            page -= 1;
          } else if (i.customId === 'zoo_next') {
            page += 1;
          }

          const updated = buildZooView();
          await i.update({
            embeds: [updated.embed],
            components: [updated.row],
          });
        } catch (err) {
          console.error('Zoo Collect Error:', err);
        }
      });

      collector.on('end', async () => {
        await zooMsg.edit({ components: [] }).catch(() => {});
      });
    },
  },

  // ၂။ တိရစ္ဆာန် ရောင်းချခြင်း (Ksell all / Ksell <rank> / Ksell <id> [count/all])
  {
    names: ['sell', 'sellall'],
    async execute(message, args, user, commandName) {
      const entries = Object.entries(user.zoo || {})
        .map(([name, rawCount]) => [name, Number(rawCount) || 0])
        .filter(([, count]) => count > 0);

      if (entries.length === 0) {
        return message.reply(
          L(user, '❌ ရောင်းစရာ တိရစ္ဆာန် တစ်ကောင်မှ မရှိပါဘူး။', '❌ You have no animals to sell.')
        );
      }

      syncCollection(user);

      const firstArg = args[0]?.toLowerCase();

      const isSellAll =
        (commandName === 'sellall' && args.length === 0) ||
        (firstArg === 'all' && args.length === 1);

      if (isSellAll) {
        const protectedCounts = {};
        for (const id of user.battleTeam || []) {
          const info = ANIMALS.find((a) => a.id === id);
          if (!info) continue;
          const owned = Number(user.zoo && user.zoo[info.name]) || 0;
          const alreadyProtected = protectedCounts[info.name] || 0;
          if (owned > alreadyProtected) {
            protectedCounts[info.name] = alreadyProtected + 1;
          }
        }

        let totalEarned = 0;
        let soldTotal = 0;
        let keptTotal = 0;
        const newZoo = {};

        for (const [name, count] of entries) {
          const info = ANIMALS.find((a) => a.name === name);
          const keepCount = Math.min(count, protectedCounts[name] || 0);
          const sellCount = count - keepCount;

          if (keepCount > 0) {
            newZoo[name] = keepCount;
            keptTotal += keepCount;
          }

          if (sellCount > 0 && info) {
            totalEarned += info.price * sellCount;
            soldTotal += sellCount;
          }
        }

        if (soldTotal === 0) {
          return message.reply(
            L(
              user,
              '🛡️ ရောင်းစရာ တိရစ္ဆာန် မရှိပါဘူး! လက်ကျန်အကောင်အားလုံးက **Battle Team** ထဲမှာ တပ်ဆင်ထားတဲ့ အကောင်တွေ ဖြစ်နေပါတယ်။\n*(အဲဒီအကောင်တွေကိုပါ ရောင်းချင်ရင် `Kteam clear` အရင်ရိုက်ပါ)*',
              '🛡️ Nothing to sell! All remaining animals are protected in your **Battle Team**.\n*(Use `Kteam clear` first if you want to sell them)*'
            )
          );
        }

        user.zoo = newZoo;
        syncBattleTeam(user);
        syncZooStats(user);
        user.balance += totalEarned;
        user.markModified('zoo');
        await user.save();

        const keepNote = keptTotal > 0
          ? L(
              user,
              `\n🛡️ *(Battle Team ထဲမှ အကောင် **${keptTotal} ကောင်** ကို မရောင်းဘဲ ချန်ထားပေးထားပါသည်)*`,
              `\n🛡️ *(Protected **${keptTotal}** Battle Team pet(s) from being sold)*`
            )
          : '';

        return message.reply(
          L(
            user,
            `💵 တိရစ္ဆာန် စုစုပေါင်း **${soldTotal.toLocaleString()} ကောင်** ကို ရောင်းချလိုက်ရာ **+${totalEarned.toLocaleString()} coins** ရရှိပါပြီ!${keepNote}`,
            `💵 Sold **${soldTotal.toLocaleString()}** animal(s) for **+${totalEarned.toLocaleString()} coins**!${keepNote}`
          )
        );
      }

      if (!firstArg) {
        return message.reply(
          L(
            user,
            '❌ ရောင်းမယ့် အကောင် ID၊ Rank သို့မဟုတ် `all` ထည့်ပေးပါ!\nဥပမာ - `Ksell ant` | `Ksell rabbit 3` | `Ksell common` | `Ksell super rare` | `Ksell all`',
            '❌ Specify an animal ID, rank, or `all`!\nExample: `Ksell ant` | `Ksell rabbit 3` | `Ksell common` | `Ksell super rare` | `Ksell all`'
          )
        );
      }

      const matchedRankTag = resolveRankTag(args);
      if (matchedRankTag) {
        const protectedCounts = {};
        for (const id of user.battleTeam || []) {
          const info = ANIMALS.find((a) => a.id === id);
          if (!info) continue;
          const owned = Number(user.zoo && user.zoo[info.name]) || 0;
          const alreadyProtected = protectedCounts[info.name] || 0;
          if (owned > alreadyProtected) {
            protectedCounts[info.name] = alreadyProtected + 1;
          }
        }

        let rankEarned = 0;
        let soldTotal = 0;
        let keptTotal = 0;

        for (const [name, count] of entries) {
          if (name.endsWith(matchedRankTag)) {
            const info = ANIMALS.find((a) => a.name === name);
            if (!info) continue;

            const keepCount = Math.min(count, protectedCounts[name] || 0);
            const sellCount = count - keepCount;

            if (keepCount > 0) {
              user.zoo[name] = keepCount;
              keptTotal += keepCount;
            } else {
              delete user.zoo[name];
            }

            if (sellCount > 0) {
              rankEarned += info.price * sellCount;
              soldTotal += sellCount;
            }
          }
        }

        if (soldTotal === 0) {
          if (keptTotal > 0) {
            return message.reply(
              L(
                user,
                `🛡️ ရောင်းစရာ **${matchedRankTag}** အကောင် မရှိပါဘူး! လက်ကျန် **${keptTotal} ကောင်** လုံးက **Battle Team** ထဲမှာ တပ်ဆင်ထားပါတယ်။\n*(အဲဒီအကောင်တွေကိုပါ ရောင်းချင်ရင် \`Kteam clear\` အရင်ရိုက်ပါ)*`,
                `🛡️ No **${matchedRankTag}** animals to sell! All **${keptTotal}** remaining are in your **Battle Team**.\n*(Use \`Kteam clear\` first to sell them)*`
              )
            );
          }
          return message.reply(
            L(
              user,
              `❌ သင့်တိရစ္ဆာန်ရုံထဲမှာ **${matchedRankTag}** အကောင် မရှိပါဘူး။`,
              `❌ You don't have any **${matchedRankTag}** animals in your zoo.`
            )
          );
        }

        syncBattleTeam(user);
        syncZooStats(user);
        user.balance += rankEarned;
        user.markModified('zoo');
        await user.save();

        const keepNote = keptTotal > 0
          ? L(
              user,
              `\n🛡️ *(Battle Team ထဲမှ **${matchedRankTag}** အကောင် **${keptTotal} ကောင်** ကို မရောင်းဘဲ ချန်ထားပေးထားပါသည်)*`,
              `\n🛡️ *(Protected **${keptTotal}** **${matchedRankTag}** Battle Team pet(s))*`
            )
          : '';

        return message.reply(
          L(
            user,
            `💵 **${matchedRankTag}** တိရစ္ဆာန် စုစုပေါင်း **${soldTotal.toLocaleString()} ကောင်** ကို ရောင်းချလိုက်ရာ **+${rankEarned.toLocaleString()} coins** ရရှိပါပြီ!${keepNote}`,
            `💵 Sold **${soldTotal.toLocaleString()}** **${matchedRankTag}** animal(s) for **+${rankEarned.toLocaleString()} coins**!${keepNote}`
          )
        );
      }

      const targetAnimal = findAnimal(firstArg);
      if (!targetAnimal) {
        return message.reply(
          L(
            user,
            `❌ \`${args.join(' ')}\` ဆိုတဲ့ တိရစ္ဆာန် ID သို့မဟုတ် Rank နာမည် မတွေ့ပါဘူး!`,
            `❌ Animal ID or rank \`${args.join(' ')}\` not found!`
          )
        );
      }

      const ownedCount = Number(user.zoo && user.zoo[targetAnimal.name]) || 0;
      if (ownedCount <= 0) {
        const meta = getAnimalMeta(targetAnimal);
        return message.reply(
          L(
            user,
            `❌ သင့်တိရစ္ဆာန်ရုံထဲမှာ ${meta.rankEmoji} ${targetAnimal.emoji} (\`${targetAnimal.id}\`) မရှိပါဘူး။`,
            `❌ You don't have ${meta.rankEmoji} ${targetAnimal.emoji} (\`${targetAnimal.id}\`) in your zoo.`
          )
        );
      }

      const qtyArg = args[1]?.toLowerCase();
      let sellCount = 1;

      if (qtyArg === 'all') {
        sellCount = ownedCount;
      } else if (qtyArg !== undefined) {
        sellCount = parseInt(qtyArg, 10);
        if (isNaN(sellCount) || sellCount <= 0) {
          return message.reply(
            L(
              user,
              '❌ ရောင်းမယ့် အရေအတွက် မှန်ကန်စွာ ထည့်ပါ! (ဥပမာ - `Ksell rabbit 2` သို့မဟုတ် `Ksell rabbit all`)',
              '❌ Enter a valid quantity! (e.g. `Ksell rabbit 2` or `Ksell rabbit all`)'
            )
          );
        }
        if (sellCount > ownedCount) {
          const meta = getAnimalMeta(targetAnimal);
          return message.reply(
            L(
              user,
              `❌ သင့်မှာ ${meta.rankEmoji} ${targetAnimal.emoji} စုစုပေါင်း **${ownedCount} ကောင်** ပဲ ရှိပါတယ်။`,
              `❌ You only have **${ownedCount}** ${meta.rankEmoji} ${targetAnimal.emoji}.`
            )
          );
        }
      }

      const earned = targetAnimal.price * sellCount;
      if (ownedCount - sellCount <= 0) {
        delete user.zoo[targetAnimal.name];
      } else {
        user.zoo[targetAnimal.name] = ownedCount - sellCount;
      }

      syncBattleTeam(user);
      syncZooStats(user);
      user.balance += earned;
      user.markModified('zoo');
      await user.save();

      const meta = getAnimalMeta(targetAnimal);
      return message.reply(
        L(
          user,
          `💵 ${meta.rankEmoji} ${targetAnimal.emoji} (\`${targetAnimal.id}\`) × \`${sellCount}\` ကို ရောင်းချလိုက်ရာ **+${earned.toLocaleString()} coins** ရရှိပါပြီ!`,
          `💵 Sold ${meta.rankEmoji} ${targetAnimal.emoji} (\`${targetAnimal.id}\`) × \`${sellCount}\` for **+${earned.toLocaleString()} coins**!`
        )
      );
    },
  },
];