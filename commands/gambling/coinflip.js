const { getUser } = require('../../models/User');
const { activeGambling, sleep, validateBet } = require('../../utils/gamblingState');
const { L } = require('../../utils/i18n');

module.exports = [
  // Coinflip ကစားခြင်း (Kcf / Kcoinflip) — Winrate 50%
  {
    names: ['cf', 'coinflip'],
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
        L(user, 'ဥပမာ - `Kcf 100` သို့မဟုတ် `Kcf all`', 'e.g. `Kcf 100` or `Kcf all`'),
        user
      );
      if (error) return message.reply(error);

      let choice = 'heads';
      if (args[1] && ['t', 'tails', 'ပန်း'].includes(args[1].toLowerCase())) {
        choice = 'tails';
      }

      activeGambling.add(message.author.id);
      try {
        user.balance -= bet;
        await user.save();

        const choiceText =
          choice === 'heads'
            ? L(user, 'ခေါင်း (Heads)', 'Heads')
            : L(user, 'ပန်း (Tails)', 'Tails');

        const msg = await message.reply(
          L(
            user,
            `🪙 **${choiceText}** ကို **${bet.toLocaleString()} coins** လောင်းပြီး အကြွေစေ့ မြှောက်လိုက်ပါပြီ...\n🔄 *အကြွေစေ့ လည်နေပါသည်...*`,
            `🪙 Bet **${bet.toLocaleString()} coins** on **${choiceText}** and flipped the coin...\n🔄 *Flipping...*`
          )
        );

        await sleep(1200);

        const CF_WIN_RATE = 0.5;
        const isWin = Math.random() < CF_WIN_RATE;
        const result = isWin ? choice : (choice === 'heads' ? 'tails' : 'heads');
        const resultText =
          result === 'heads'
            ? L(user, '👑 ခေါင်း (Heads)', '👑 Heads')
            : L(user, '🌸 ပန်း (Tails)', '🌸 Tails');

        if (isWin) {
          const freshUser = await getUser(message.author.id, message.author.username);
          freshUser.balance += bet * 2;
          await freshUser.save();
          return msg.edit(
            L(
              user,
              `🪙 အကြွေစေ့ ကျသွားပါပြီ — **${resultText}**!\n🎉 **နိုင်ပါတယ်!** **+${bet.toLocaleString()} coins** ရရှိပါတယ်။`,
              `🪙 The coin landed on **${resultText}**!\n🎉 **You won!** **+${bet.toLocaleString()} coins**.`
            )
          );
        }

        return msg.edit(
          L(
            user,
            `🪙 အကြွေစေ့ ကျသွားပါပြီ — **${resultText}**!\n😢 **ရှုံးသွားပါတယ်!** **-${bet.toLocaleString()} coins** ဆုံးရှုံးသွားပါတယ်။`,
            `🪙 The coin landed on **${resultText}**!\n😢 **You lost!** **-${bet.toLocaleString()} coins**.`
          )
        );
      } finally {
        activeGambling.delete(message.author.id);
      }
    },
  },
];