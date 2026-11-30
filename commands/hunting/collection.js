const { EmbedBuilder } = require('discord.js');
const { getUser } = require('../../models/User');
const ANIMALS = require('../../data/animals');
const { RANKS, syncCollection } = require('../../utils/huntingHelper');
const { L, isEn } = require('../../utils/i18n');

const COL_RANK_ALIASES = {
  c: 'Common',
  com: 'Common',
  common: 'Common',
  u: 'Uncommon',
  uc: 'Uncommon',
  uncom: 'Uncommon',
  uncommon: 'Uncommon',
  r: 'Rare',
  rare: 'Rare',
  sr: 'Super Rare',
  srare: 'Super Rare',
  superrare: 'Super Rare',
  e: 'Epic',
  epic: 'Epic',
  ue: 'Ultra Epic',
  uepic: 'Ultra Epic',
  ultraepic: 'Ultra Epic',
  l: 'Legendary',
  leg: 'Legendary',
  legend: 'Legendary',
  legendary: 'Legendary',
  m: 'Mythical',
  myth: 'Mythical',
  mythic: 'Mythical',
  mythical: 'Mythical',
  d: 'Divine',
  dv: 'Divine',
  div: 'Divine',
  divine: 'Divine',
  cl: 'Celestial',
  cel: 'Celestial',
  celestial: 'Celestial',
};

function formatAnimalLabel(animal, englishMode) {
  if (!englishMode) {
    return animal.name.replace(/\s*\([^)]*\)\s*$/, '').trim();
  }
  return String(animal.id || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function buildBar(current, total, size = 10) {
  const ratio = total > 0 ? Math.min(1, Math.max(0, current / total)) : 0;
  const filled = Math.round(ratio * size);
  return '🟩'.repeat(filled) + '⬛'.repeat(size - filled);
}

module.exports = [
  // တိရစ္ဆာန် စုဆောင်းမှု Pokédex (Kcol [@user] [rank] / Kcollection)
  {
    names: ['col', 'collection', 'dex', 'pokedex'],
    async execute(message, args, user) {
      const mentioned = message.mentions.users.first();
      const targetDiscord = mentioned || message.author;

      if (targetDiscord.bot) {
        return message.reply(
          L(user, '❌ Bot များ၏ Collection ကို ကြည့်၍ မရပါ။', '❌ You cannot view a bot collection.')
        );
      }

      const targetUser =
        targetDiscord.id === message.author.id
          ? user
          : await getUser(targetDiscord.id, targetDiscord.username);

      const prevCount = (targetUser.collectedAnimals || []).length;
      syncCollection(targetUser);
      if ((targetUser.collectedAnimals || []).length !== prevCount) {
        await targetUser.save();
      }

      const collectedSet = new Set(targetUser.collectedAnimals || []);
      const rankArgs = args.filter((a) => !a.startsWith('<@'));

      // သတ်မှတ်ထားသော Rank တစ်ခုချင်းစီ အသေးစိတ်ကြည့်ခြင်း (ဥပမာ - Kcol divine)
      if (rankArgs.length > 0) {
        const normalized = rankArgs.join('').toLowerCase().replace(/[\s._-]+/g, '');
        const matchedRankName = COL_RANK_ALIASES[normalized];
        const rankInfo = RANKS.find((r) => r.name === matchedRankName);

        if (!rankInfo) {
          return message.reply(
            L(
              user,
              '❌ Rank နာမည် မမှန်ပါ! (ဥပမာ - `Kcol common`, `Kcol super rare`, `Kcol divine`, `Kcol celestial`)',
              '❌ Invalid rank name! (e.g. `Kcol common`, `Kcol super rare`, `Kcol divine`, `Kcol celestial`)'
            )
          );
        }

        const rankTag = `(${rankInfo.name})`;
        const rankAnimals = ANIMALS.filter((a) => a.name.endsWith(rankTag));
        const unlockedInRank = rankAnimals.filter((a) => collectedSet.has(a.id)).length;
        const englishMode = isEn(user);

        const lines = rankAnimals.map((a) => {
          const unlocked = collectedSet.has(a.id);
          const label = formatAnimalLabel(a, englishMode);
          return unlocked
            ? `✅ ${a.emoji} **${label}** \`(${a.id})\` — 💰 ${a.price.toLocaleString()}`
            : `⬛ ❓ *???* \`(${a.id})\``;
        });

        const embed = new EmbedBuilder()
          .setColor('#9B59B6')
          .setTitle(
            `${rankInfo.emoji} ${targetDiscord.username}'s ${rankInfo.name} Collection (${unlockedInRank}/${rankAnimals.length})`
          )
          .setDescription(
            `${buildBar(unlockedInRank, rankAnimals.length)}\n\n${lines.join('\n')}`
          )
          .setFooter({
            text: L(
              user,
              'အားလုံးကြည့်ရန် `Kcol` ဟု ရိုက်ပါ',
              'Type `Kcol` to view full collection overview'
            ),
          });

        return message.reply({ embeds: [embed] });
      }

      // Rank ၁၀ ဆင့်လုံး အကျဉ်းချုပ် Overview ပြသခြင်း
      const totalSpecies = ANIMALS.length;
      const totalCollected = collectedSet.size;
      const totalPct = totalSpecies > 0 ? Math.round((totalCollected / totalSpecies) * 100) : 0;

      const rankLines = RANKS.map((r) => {
        const rankTag = `(${r.name})`;
        const rankAnimals = ANIMALS.filter((a) => a.name.endsWith(rankTag));
        const unlocked = rankAnimals.filter((a) => collectedSet.has(a.id)).length;
        const icons = rankAnimals
          .map((a) => (collectedSet.has(a.id) ? a.emoji : '⬛'))
          .join('');
        return `${r.emoji} **${r.name}** \`(${unlocked}/${rankAnimals.length})\`\n${icons}`;
      });

      const embed = new EmbedBuilder()
        .setColor(totalCollected >= totalSpecies ? '#FFD700' : '#9B59B6')
        .setTitle(
          L(
            user,
            `📖 ${targetDiscord.username} ၏ တိရစ္ဆာန် Collection (${totalCollected}/${totalSpecies} • ${totalPct}%)`,
            `📖 ${targetDiscord.username}'s Animal Collection (${totalCollected}/${totalSpecies} • ${totalPct}%)`
          )
        )
        .setDescription(`${buildBar(totalCollected, totalSpecies, 12)}\n\n${rankLines.join('\n')}`)
        .setFooter({
          text: L(
            user,
            'Rank အသေးစိတ်ကြည့်ရန်: Kcol <rank> (ဥပမာ - Kcol divine)',
            'View rank details: Kcol <rank> (e.g. Kcol divine)'
          ),
        });

      return message.reply({ embeds: [embed] });
    },
  },
];