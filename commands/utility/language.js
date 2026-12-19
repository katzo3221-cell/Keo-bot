const { bridge: legacyDrain } = require('../../utils/legacyDrain');
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');
const { getUser } = require('../../models/User.js');
const { normalizeLang, setLangCache, getLang, L } = require('../../utils/i18n');

const EPHEMERAL_FLAG = MessageFlags?.Ephemeral ?? 64;

module.exports = [
  // ဘာသာစကား ပြောင်းလဲခြင်း (Klang [mm|en] / Klanguage [mm|en])
  {
    names: ['lang', 'language'],
    async execute(message, args, user) {
      // တိုက်ရိုက် Command ဖြင့် ပြောင်းလဲခြင်း (ဥပမာ - Klang en / Klang mm)
      if (args[0]) {
        const nextLang = normalizeLang(args[0]);
        if (!nextLang) {
          return message.reply(
            L(
              user,
              '❌ ဘာသာစကား မမှန်ပါ! `Klang mm` (မြန်မာ) သို့မဟုတ် `Klang en` (English) ဟု ရိုက်ထည့်ပါ။',
              '❌ Invalid language! Use `Klang mm` (Myanmar) or `Klang en` (English).'
            )
          );
        }

        user.lang = nextLang;
        await user.save();
        setLangCache(message.author.id, nextLang);

        return message.reply(
          nextLang === 'en'
            ? '🇬🇧 Language has been changed to **English**!'
            : '🇲🇲 ဘာသာစကားကို **မြန်မာ (Myanmar)** သို့ ပြောင်းလဲပြီးပါပြီ!'
        );
      }

      // ခလုတ်ဖြင့် ရွေးချယ်ရန် Menu ပြသခြင်း
      const buildMenu = (currentLang) => {
        const isEnglish = currentLang === 'en';
        const embed = new EmbedBuilder()
          .setColor('#5865F2')
          .setTitle(isEnglish ? '🌐 Language Settings' : '🌐 ဘာသာစကား ရွေးချယ်ရန် (Language)')
          .setDescription(
            isEnglish
              ? 'Current Language: **🇬🇧 English**\nChoose your preferred language below, or type `Klang mm` / `Klang en`.'
              : 'လက်ရှိ ဘာသာစကား: **🇲🇲 မြန်မာ (Myanmar)**\nအောက်ပါခလုတ်မှ ရွေးချယ်ပါ သို့မဟုတ် `Klang mm` / `Klang en` ဟု တိုက်ရိုက်ရိုက်နိုင်ပါသည်။'
          );

        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId('lang_mm')
            .setLabel('🇲🇲 မြန်မာ (MM)')
            .setStyle(isEnglish ? ButtonStyle.Secondary : ButtonStyle.Success),
          new ButtonBuilder()
            .setCustomId('lang_en')
            .setLabel('🇬🇧 English (EN)')
            .setStyle(isEnglish ? ButtonStyle.Success : ButtonStyle.Secondary)
        );

        return { embed, row };
      };

      const initial = buildMenu(getLang(user));
      const menuMsg = await message.reply({
        embeds: [initial.embed],
        components: [initial.row],
      });

      const collector = legacyDrain.createCollector(menuMsg, { time: 30000 });

      legacyDrain.on(collector, 'collect', async (i) => {
        try {
          if (i.user.id !== message.author.id) {
            return i.reply({
              content: L(
                i.user.id,
                '❌ ဒါက သင့်ရဲ့ Language Menu မဟုတ်ပါဘူး!',
                '❌ This is not your language menu!'
              ),
              flags: EPHEMERAL_FLAG,
            });
          }

          const selected = i.customId === 'lang_en' ? 'en' : 'mm';
          const freshUser = await getUser(message.author.id, message.author.username);
          freshUser.lang = selected;
          await freshUser.save();
          setLangCache(message.author.id, selected);

          const updated = buildMenu(selected);
          await i.update({
            embeds: [updated.embed],
            components: [updated.row],
          });
        } catch (err) {
          console.error('Lang Collect Error:', err);
        }
      });

      legacyDrain.on(collector, 'end', async () => {
        await menuMsg.edit({ components: [] }).catch(() => {});
      });
    },
  },
];