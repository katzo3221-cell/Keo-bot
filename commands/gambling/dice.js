const { getUser } = require('../../models/User');
const { activeGambling, sleep, validateBet } = require('../../utils/gamblingState');
const { L } = require('../../utils/i18n');

module.exports = [
  // အံစာတုံး အသေး/အကြီး/လန့် ကစားခြင်း (Kd / Kdice) — Small/Big 1x | Triple 32x
  {
    names: ['d', 'dice'],
    async execute(message, args, user) {
      if (activeGambling.has(message.author.id)) {
        return message.reply(
          L(
            user,
            '🎲 သင်သည် လောင်းကစားပွဲတစ်ခု ကစားနေဆဲ ဖြစ်ပါတယ်! အရင်ပွဲ ပြီးအောင် စောင့်ပါ။',
            '🎲 You already have an active gambling game! Finish it first.'
          )
        );
      }

      const { bet, error } = validateBet(
        args[0],
        user.balance,
        L(user, 'ဥပမာ - `Kd 1000 s` / `Kd all b` / `Kd 500 t`', 'e.g. `Kd 1000 s` / `Kd all b` / `Kd 500 t`'),
        user
      );
      if (error) return message.reply(error);

      const rawChoice = args[1]?.toLowerCase();
      let choice = null;
      if (['s', 'small', 'အသေး'].includes(rawChoice)) choice = 'small';
      else if (['b', 'big', 'အကြီး'].includes(rawChoice)) choice = 'big';
      else if (['t', 'triple', 'lan', 'လန့်'].includes(rawChoice)) choice = 'triple';

      if (!choice) {
        return message.reply(
          L(
            user,
            '❌ ရွေးချယ်မှု ထည့်ပေးပါ! (`s` = အသေး | `b` = အကြီး | `t` = လန့် 32x)\nဥပမာ - `Kd 1000 s` သို့မဟုတ် `Kd all b`',
            '❌ Choose an option! (`s` = Small | `b` = Big | `t` = Triple 32x)\nExample: `Kd 1000 s` or `Kd all b`'
          )
        );
      }

      activeGambling.add(message.author.id);
      try {
        user.balance -= bet;
        await user.save();

        const choiceMap = {
          small: L(user, '🔽 အသေး (4-10)', '🔽 Small (4-10)'),
          big: L(user, '🔼 အကြီး (11-17)', '🔼 Big (11-17)'),
          triple: L(user, '🔥 လန့် (3 လုံးတူ • 32x)', '🔥 Triple (All 3 same • 32x)'),
        };
        const diceEmojis = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣'];

        const msg = await message.reply(
          L(
            user,
            `🎲 **${choiceMap[choice]}** ကို **${bet.toLocaleString()} coins** လောင်းပြီး အံစာခေါက်လိုက်ပါပြီ...\n**[ 🔄 | 🔄 | 🔄 ]** *အံစာတုံး လှိမ့်နေပါသည်...*`,
            `🎲 Bet **${bet.toLocaleString()} coins** on **${choiceMap[choice]}** and rolled the dice...\n**[ 🔄 | 🔄 | 🔄 ]** *Rolling dice...*`
          )
        );

        await sleep(1200);

        const d1 = Math.floor(Math.random() * 6) + 1;
        const d2 = Math.floor(Math.random() * 6) + 1;
        const d3 = Math.floor(Math.random() * 6) + 1;
        const sum = d1 + d2 + d3;

        const isTriple = d1 === d2 && d2 === d3;
        let actualResult = '';
        let resultLabel = '';

        if (isTriple) {
          actualResult = 'triple';
          resultLabel = L(user, `🔥 လန့် (${d1}-${d2}-${d3})`, `🔥 Triple (${d1}-${d2}-${d3})`);
        } else if (sum >= 4 && sum <= 10) {
          actualResult = 'small';
          resultLabel = L(user, `🔽 အသေး (ပေါင်းလဒ်: ${sum})`, `🔽 Small (Sum: ${sum})`);
        } else {
          actualResult = 'big';
          resultLabel = L(user, `🔼 အကြီး (ပေါင်းလဒ်: ${sum})`, `🔼 Big (Sum: ${sum})`);
        }

        const board = `🎲 **[ ${diceEmojis[d1 - 1]} | ${diceEmojis[d2 - 1]} | ${diceEmojis[d3 - 1]} ]** ➔ **${resultLabel}**`;

        if (choice === actualResult) {
          const multiplier = choice === 'triple' ? 32 : 1;
          const winnings = bet * multiplier;
          const freshUser = await getUser(message.author.id, message.author.username);
          freshUser.balance += bet + winnings;
          await freshUser.save();

          const tripleNote = choice === 'triple' ? ' (**32x JACKPOT!**)' : '';
          return msg.edit(
            L(
              user,
              `${board}\n🎉 **အနိုင်ရရှိပါတယ်!**${tripleNote} **+${winnings.toLocaleString()} coins** ရရှိပါတယ်။`,
              `${board}\n🎉 **You won!**${tripleNote} **+${winnings.toLocaleString()} coins**.`
            )
          );
        }

        const lanLossNote =
          isTriple && choice !== 'triple'
            ? L(
                user,
                ' *(လန့် ကျသွားသဖြင့် အသေး/အကြီး ရှုံးပါသည်)*',
                ' *(Triple rolled—Small/Big bets lose)*'
              )
            : '';

        return msg.edit(
          L(
            user,
            `${board}\n💸 **ရှုံးသွားပါတယ်!**${lanLossNote} **-${bet.toLocaleString()} coins** ဆုံးရှုံးသွားပါတယ်။`,
            `${board}\n💸 **You lost!**${lanLossNote} **-${bet.toLocaleString()} coins**.`
          )
        );
      } finally {
        activeGambling.delete(message.author.id);
      }
    },
  },
];