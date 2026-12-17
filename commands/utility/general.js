const { COLORS, select, openMenu } = require('../../utils/ui');
const {
  EmbedBuilder,
  PermissionsBitField,
} = require('discord.js');

const { isOwner } = require('../../utils/helpers');
const { L } = require('../../utils/i18n');

const sleep = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

module.exports = [

  // ==========================================
  // REPEAT COMMAND
  // ==========================================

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
        Boolean(
          message.member?.permissions?.has(
            PermissionsBitField.Flags.ManageMessages
          )
        );

      const maxRepeat = isAdminOrOwner ? 10 : 3;
      const maxLength = isAdminOrOwner ? 2000 : 300;

      let count = 1;
      let text = '';

      if (/^\d+$/.test(args[0])) {

        count = Math.min(
          Math.max(parseInt(args[0], 10), 1),
          maxRepeat
        );

        text = args.slice(1).join(' ');

      } else {

        text = args.join(' ');
      }

      if (!text.trim()) {

        return message.reply(
          L(
            user,
            '❌ အကြိမ်ရေ နောက်မှာ စာသားထည့်ပေးပါ!',
            '❌ Please include text after the repeat count!'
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

  // ==========================================
  // HELP & COMMAND GUIDE
  // ==========================================

  {
    names: [
      'help',
      'command',
      'commands',
      'cmd',
    ],

    async execute(message, args, user) {

      if (args[0] === 'zoo' && require('../../utils/zoo/migration').enabled()) {
        return message.reply(L(user, 'Zoo V2 အမိန့်များ', 'Zoo V2 commands') + '\n' +
          '`kh` · `kpity` · `kmap` · `kzone` · `ktravel` · `ktarget`\n' +
          '`kzoo` · `kcollection` · `kanimal` · `kachievements` · `kclaim collection all`\n' +
          '`kshop` · `kbuy` · `kequip` · `kinv` · `kopen` · `klock` · `kunlock` · `ksell`\n' +
          (require('../../utils/zoo/trading').tradingEnabled() ? '`ktrade` · `kmarket` · `kauction` · ' : '') +
          '`kunique`\n' +
          '`kb` · `kteam` · `kformation` · `kstrategy` · `ktraining` · `kbattle history|stats|skills`');
      }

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

          // ==================================
          // ECONOMY
          // ==================================

          {
            name: L(
              user,
              '💰 Economy (စီးပွားရေး)',
              '💰 Economy'
            ),

            value:
              '`Kcash`, `Kdaily`, `Kwork`, ' +
              '`Kshop`, `Kbuy <ID>`, `Kuse <ID>`, ' +
              '`Kinv`, `Kgive @user <amount>`, ' +
              '`Ktop [cash/lvl/battle/zoo/col]`',
          },

          // ==================================
          // HUNTING & COLLECTION
          // ==================================

          {
            name: '🏹 Hunting, Zoo & Collection',

            value: L(
              user,
              '`Khunt` (`Kh`), `Kzoo` (`Kz`), ' +
              '`Kzoo id` (`Kzooid`), ' +
              '`Kcol [@user] [rank]`, ' +
              '`Ksell <id> [အရေအတွက်/all]`, ' +
              '`Ksell <rank>`, `Ksell all`, ' +
              '`Kopen 000 [အရေအတွက်/all]`',

              '`Khunt` (`Kh`), `Kzoo` (`Kz`), ' +
              '`Kzoo id` (`Kzooid`), ' +
              '`Kcol [@user] [rank]`, ' +
              '`Ksell <id> [qty/all]`, ' +
              '`Ksell <rank>`, `Ksell all`, ' +
              '`Kopen 000 [qty/all]`'
            ),
          },

          // ==================================
          // GAMBLING GAMES
          // ==================================

          {
            name:
              '🎲 Gambling & PvP (Max Bet: 250,000 coins)',

            value: L(
              user,

              '🪙 Coinflip — `Kcf <amount/all> [h/t]`\n' +
              '🎰 Slots — `Ks <amount/all>`\n' +
              '🎲 Dice — `Kd <amount/all> <s/b/t>`\n' +
              '🃏 Blackjack — `Kbj [@user] <amount/all>`\n' +
              '🎴 ရှမ်းကိုးမီး — `Kskm [@user] <amount/all>`\n' +
              '🐾 Gin — `Kgin <amount/all> [အကောင်]`\n' +
              '💣 Mines 3×3 — `Kmine <amount/all> [ဗုံး 1-6]`\n' +
              '💣 Mines 4×4 — `Kmines <amount/all> [ဗုံး 1-11]`\n' +
              '✊ RPS — `Krps @user <amount/all>`',

              '🪙 Coinflip — `Kcf <amount/all> [h/t]`\n' +
              '🎰 Slots — `Ks <amount/all>`\n' +
              '🎲 Dice — `Kd <amount/all> <s/b/t>`\n' +
              '🃏 Blackjack — `Kbj [@user] <amount/all>`\n' +
              '🎴 Shan Koe Mee — `Kskm [@user] <amount/all>`\n' +
              '🐾 Gin — `Kgin <amount/all> [animal]`\n' +
              '💣 Mines 3×3 — `Kmine <amount/all> [bombs 1-6]`\n' +
              '💣 Mines 4×4 — `Kmines <amount/all> [bombs 1-11]`\n' +
              '✊ RPS — `Krps @user <amount/all>`'
            ),
          },

          // ==================================
          // NEW ARCADE GAMES
          // ==================================

          {
            name: L(
              user,
              '🎮 Arcade ဂိမ်းအသစ်များ',
              '🎮 New Arcade Games'
            ),

            value: L(
              user,

              '🐉 **Dragon Tiger**\n' +
              '`Kdt <amount/all> <d/t/tie>`\n' +
              'Dragon၊ Tiger သို့မဟုတ် Tie ရွေးပါ။\n\n' +

              '🎡 **Roulette**\n' +
              '`Kroulette <amount/all> <choice>`\n' +
              'ရွေးချယ်မှု: `red`, `black`, `odd`, `even`, ' +
              '`low`, `high`, `0-36`\n\n' +

              '🔵 **Plinko**\n' +
              '`Kplinko <amount/all>`\n' +
              'ဘောလုံးကျရောက်သည့် အကွက်အလိုက် ရလဒ်ထွက်ပါမည်။',

              '🐉 **Dragon Tiger**\n' +
              '`Kdt <amount/all> <d/t/tie>`\n' +
              'Choose Dragon, Tiger or Tie.\n\n' +

              '🎡 **Roulette**\n' +
              '`Kroulette <amount/all> <choice>`\n' +
              'Choices: `red`, `black`, `odd`, `even`, ' +
              '`low`, `high`, `0-36`\n\n' +

              '🔵 **Plinko**\n' +
              '`Kplinko <amount/all>`\n' +
              'Drop the ball into a multiplier slot.'
            ),
          },

          // ==================================
          // BATTLE
          // ==================================

          {
            name: L(
              user,
              '⚔️ Battle (တိုက်ခိုက်ခြင်း)',
              '⚔️ Battle'
            ),

            value:
              '`Kbattle` (`Kb`), ' +
              '`Kbattle @user`, ' +
              '`Kteam <id1> [id2] [id3]`, ' +
              '`Kteam clear`',
          },

          // ==================================
          // SOCIAL ACTIONS
          // ==================================

          {
            name: L(
              user,
              '🤗 Actions (လှုပ်ရှားမှု ၂၂ မျိုး)',
              '🤗 Actions (22 Social Actions)'
            ),

            value:
              '`Kcuddle`, `Khug`, `Kkiss`, ' +
              '`Klick`, `Knom`, `Kpat`, ' +
              '`Kpoke`, `Kslap`, `Kstare`, ' +
              '`Khighfive`, `Kbite`, `Kgreet`, ' +
              '`Kpunch`, `Khandholding`, `Ktickle`, ' +
              '`Kkill`, `Khold`, `Kpats`, ' +
              '`Kwave`, `Kboop`, `Ksnuggle`, ' +
              '`Kbully` (`@user`)',
          },

          // ==================================
          // MARRIAGE
          // ==================================

          {
            name: L(
              user,
              '💍 Marriage (လက်ထပ်စနစ်)',
              '💍 Marriage'
            ),

            value:
              '`Kbuy <041-045>`, ' +
              '`Kmarry @user <041-045>`, ' +
              '`Kdivorce`, `Kprofile [@user]`',
          },

          // ==================================
          // UTILITY & QUEST
          // ==================================

          {
            name: '🛠️ Utility, Quest & Language',

            value: L(
              user,

              '`Klang [mm/en]`, ' +
              '`Kprofile [@user]`, ' +
              '`Kquest` (`Kquest claim`), ' +
              '`Krepeat [အကြိမ်ရေ] <စာသား>`, ' +
              '`Khelp`, `Kcommand`, `Kcommands`, `Kcmd`, `Kbotstats`',

              '`Klang [mm/en]`, ' +
              '`Kprofile [@user]`, ' +
              '`Kquest` (`Kquest claim`), ' +
              '`Krepeat [count] <text>`, ' +
              '`Khelp`, `Kcommand`, `Kcommands`, `Kcmd`, `Kbotstats`'
            ),
          }
        )

        .setFooter({
          text: L(
            user,
            'Keo Bot • Virtual Coins Only • ပျော်ရွှင်စွာ ကစားနိုင်ပါစေ!',
            'Keo Bot • Virtual Coins Only • Have fun playing!'
          ),
        });

      const groups = [
        { value: 'home', label: 'Home', emoji: '🏠' },
        { value: 'economy', label: 'Economy', emoji: '💰', indexes: [0], color: COLORS.economy },
        { value: 'animals', label: 'Animals', emoji: '🐾', indexes: [1], color: COLORS.animals },
        { value: 'gambling', label: 'Gambling', emoji: '🎲', indexes: [2, 3], color: COLORS.gambling },
        { value: 'battle', label: 'Battle', emoji: '⚔️', indexes: [4], color: COLORS.battle },
        { value: 'social', label: 'Social & Marriage', emoji: '💗', indexes: [5, 6], color: COLORS.marriage },
        { value: 'utility', label: 'Utility & Profile', emoji: '⚙️', indexes: [7], color: COLORS.purple },
        { value: 'quiz', label: 'Quiz', emoji: '🧠', indexes: [], color: COLORS.purple },
      ];
      const fields = helpEmbed.toJSON().fields;
      const menuOptions = groups.map(({ value, label, emoji }) => ({ value, label, emoji }));
      const aliases = { arcade: 'gambling', games: 'gambling', zoo: 'animals', profile: 'utility', marriage: 'social' };
      const arg = args[0]?.toLowerCase();
      const requested = aliases[arg] || arg;
      const initial = groups.some(g => g.value === requested) ? requested : 'home';
      const render = view => {
        const group = groups.find(g => g.value === view);
        const embed = new EmbedBuilder().setColor(group.color || COLORS.purple).setTitle(`✦ KEO HELP • ${group.label.toUpperCase()}`).setFooter({ text: 'KEO • Prefix K • MM / EN • Virtual Coins Only' });
        if (view === 'home') {
          embed.setDescription(L(user, 'ကြိုဆိုပါတယ်! Category ရွေးပြီး Command များကြည့်ပါ။', 'Welcome! Choose a category to explore commands.'));
          embed.addFields(groups.slice(1).map(g => ({ name: `${g.emoji} ${g.label}`, value: `\`Khelp ${g.value}\``, inline: true })));
        } else {
          if (group.indexes.length) embed.addFields(group.indexes.map(i => fields[i]));
          if (view === 'quiz') embed.addFields({ name: '🧠 Quiz Center', value: L(user, '`Kquiz [category] [difficulty]` — အခမဲ့၊ 30s\n`Kquiz tournament` — 10 stages၊ တစ်နေ့တစ်ကြိမ်\n`Kquiz @user <bet>` — 5 questions\n`Kquiz daily` — 5 questions\n`Kquiz event` — server manager\n`Kquiz categories`, `Kquiz stats`, `Kquiz top`, `Kquiz help`', '`Kquiz [category] [difficulty]` — free, 30s\n`Kquiz tournament` — 10 stages, once per day\n`Kquiz @user <bet>` — 5 questions\n`Kquiz daily` — 5 questions\n`Kquiz event` — server manager\n`Kquiz categories`, `Kquiz stats`, `Kquiz top`, `Kquiz help`') });
          if (view === 'social') embed.addFields({name:'🍀 Pray & Curse',value:'`Kpray [@user]` • `Kcurse [@user]` • `Kluck [@user]` • `Kcurse on/off` • `Kcd`\nFree • Shared 10m • Permanent stacks • No expiry'});
          if (view === 'utility') embed.addFields({ name: 'Profile', value: '`Kp [@user]` • `Ksetbio <text>` • `Ksettitle <text>`' }, { name: 'Player Authorization', value: '`Kauth` • `Krules` • `Kstart` — read and accept rules; new player reward 50,000 coins once.' });
        }
        return { embeds: [embed], components: [select('keo_help', menuOptions, view, 'Select a category')] };
      };
      return openMenu(message, user, initial, render, i => i.isStringSelectMenu() && i.customId === 'keo_help' && groups.some(g => g.value === i.values[0]) ? i.values[0] : null, { key: 'help' });
    },
  },
];