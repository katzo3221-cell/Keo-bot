const { EmbedBuilder, PermissionsBitField } = require('discord.js');
const { isOwner } = require('../../utils/helpers');
const { L } = require('../../utils/i18n');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = [
  // ၁။ စကားပြန်ပြောခိုင်းခြင်း (Krepeat / Krep / Ksay)
  {
    names: ['repeat', 'rep', 'say'],
    async execute(message, args, user) {
      if (args.length === 0) {
        return message.reply(
          L(
            user,
            '❌ ပြောခိုင်းမယ့် စာသား ထည့်ပေးပါ!\nဥပမာ - `Krepeat 3 မင်္ဂလာပါ` သို့မဟုတ် `Krepeat မင်္ဂလာပါ`',
            '❌ Please enter text to repeat!\nExample: `Krepeat 3 Hello` or `Krepeat Hello`'
          )
        );
      }

      const isAdminOrOwner =
        isOwner(message.author.id) ||
        Boolean(message.member?.permissions?.has(PermissionsBitField.Flags.ManageMessages));

      const maxRepeat = isAdminOrOwner ? 10 : 3;
      const maxLength = isAdminOrOwner ? 2000 : 300;

      let count = 1;
      let text = '';

      if (/^\d+$/.test(args[0])) {
        count = Math.min(Math.max(parseInt(args[0], 10), 1), maxRepeat);
        text = args.slice(1).join(' ');
      } else {
        text = args.join(' ');
      }

      if (!text.trim()) {
        return message.reply(
          L(
            user,
            '❌ အကြိမ်ရေ နောက်မှာ ပြောခိုင်းမယ့် စာသားပါ ထည့်ပေးပါ! (ဥပမာ - `Krepeat 3 မင်္ဂလာပါ`)',
            '❌ Please include text after the repeat count! (e.g. `Krepeat 3 Hello`)'
          )
        );
      }

      const cleanText = text.slice(0, maxLength);

      if (isAdminOrOwner) {
        await message.delete().catch(() => {});
      }

      for (let i = 0; i < count; i++) {
        await message.channel.send({
          content: cleanText,
          allowedMentions: { parse: [] },
        });
        if (i < count - 1) {
          await sleep(700);
        }
      }
    },
  },

  // ၂။ Command စာရင်းကြည့်ရန် (Khelp)
  {
    names: ['help'],
    async execute(message, args, user) {
      const helpEmbed = new EmbedBuilder()
        .setColor('#5865F2')
        .setTitle(
          L(
            user,
            '📜 Keo Bot အသုံးပြုနည်း Command လမ်းညွှန်',
            '📜 Keo Bot Command Guide'
          )
        )
        .addFields(
          {
            name: L(user, '💰 Economy (စီးပွားရေး)', '💰 Economy'),
            value: '`Kcash`, `Kdaily`, `Kwork`, `Kshop`, `Kbuy <ID>`, `Kuse <ID>`, `Kinv`, `Kgive @user <amount>`, `Ktop [cash/lvl/battle/zoo/col]`',
          },
          {
            name: '🏹 Hunting, Zoo & Collection',
            value: L(
              user,
              '`Khunt` (`Kh`), `Kzoo` (`Kz`), `Kzoo id` (`Kzooid`), `Kcol [@user] [rank]`, `Ksell <id> [အရေအတွက်/all]`, `Ksell <rank>`, `Ksell all`, `Kopen 000 [အရေအတွက်/all]`',
              '`Khunt` (`Kh`), `Kzoo` (`Kz`), `Kzoo id` (`Kzooid`), `Kcol [@user] [rank]`, `Ksell <id> [qty/all]`, `Ksell <rank>`, `Ksell all`, `Kopen 000 [qty/all]`'
            ),
          },
          {
            name: '🎲 Gambling & PvP (Max Bet: 250,000 coins)',
            value: L(
              user,
              '`Kcf <amount/all> [h/t]`, `Ks <amount/all>`, `Kd <amount/all> <s/b/t>`, `Kbj [@user] <amount/all>`, `Kskm [@user] <amount/all>`, `Kgin <amount/all> [အကောင်]`, `Kmine <amount/all> [ဗုံး 1-6]` (3×3), `Kmines <amount/all> [ဗုံး 1-11]` (4×4), `Krps @user <amount/all>`',
              '`Kcf <amount/all> [h/t]`, `Ks <amount/all>`, `Kd <amount/all> <s/b/t>`, `Kbj [@user] <amount/all>`, `Kskm [@user] <amount/all>`, `Kgin <amount/all> [animal]`, `Kmine <amount/all> [bombs 1-6]` (3×3), `Kmines <amount/all> [bombs 1-11]` (4×4), `Krps @user <amount/all>`'
            ),
          },
          {
            name: L(user, '⚔️ Battle (တိုက်ခိုက်ခြင်း)', '⚔️ Battle'),
            value: '`Kbattle` (`Kb`), `Kbattle @user`, `Kteam <id1> [id2] [id3]`, `Kteam clear`',
          },
          {
            name: L(user, '🤗 Actions (လှုပ်ရှားမှု ၂၂ မျိုး)', '🤗 Actions (22 Social Actions)'),
            value: '`Kcuddle`, `Khug`, `Kkiss`, `Klick`, `Knom`, `Kpat`, `Kpoke`, `Kslap`, `Kstare`, `Khighfive`, `Kbite`, `Kgreet`, `Kpunch`, `Khandholding`, `Ktickle`, `Kkill`, `Khold`, `Kpats`, `Kwave`, `Kboop`, `Ksnuggle`, `Kbully` (`@user`)',
          },
          {
            name: L(user, '💍 Marriage (လက်ထပ်စနစ်)', '💍 Marriage'),
            value: '`Kbuy <041-045>`, `Kmarry @user <041-045>`, `Kdivorce`, `Kprofile [@user]`',
          },
          {
            name: L(user, '🛠️ Utility, Quest & Language', '🛠️ Utility, Quest & Language'),
            value: L(
              user,
              '`Klang [mm/en]`, `Kprofile [@user]` (`Klvl`), `Kcd`, `Kquest` (`Kquest claim`), `Kavatar` (`[@user]`), `Krepeat [အကြိမ်ရေ] <စာသား>`, `Khelp`',
              '`Klang [mm/en]`, `Kprofile [@user]` (`Klvl`), `Kcd`, `Kquest` (`Kquest claim`), `Kavatar` (`[@user]`), `Krepeat [count] <text>`, `Khelp`'
            ),
          }
        )
        .setFooter({
          text: L(user, 'ပျော်ရွှင်စွာ ကစားနိုင်ပါစေ!', 'Have fun playing Keo Bot!'),
        });

      return message.reply({ embeds: [helpEmbed] });
    },
  },
];