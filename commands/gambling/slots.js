const { getUser } = require('../../models/User');
const { activeGambling, sleep, validateBet } = require('../../utils/gamblingState');
const { L } = require('../../utils/i18n');

module.exports = [
  // Slots ကစားခြင်း (Ks / Kslots) — ၂ ခုတူ 1.5x | ၃ ခုတူ 5x
  {
    names: ['s', 'slots'],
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
        L(user, 'ဥပမာ - `Kslots 100` သို့မဟုတ် `Kslots all`', 'e.g. `Kslots 100` or `Kslots all`'),
        user
      );
      if (error) return message.reply(error);

      activeGambling.add(message.author.id);
      try {
        user.balance -= bet;
        await user.save();

        const items = ['🍒', '🍋', '🍇', '🍉', '🔔', '💎', '7️⃣'];
        const spinEmoji = '🔄';
        const spinText = L(user, '*Slot စက်လှည့်နေပါသည်...*', '*Spinning the slots...*');

        const slot1 = items[Math.floor(Math.random() * items.length)];
        const slot2 = items[Math.floor(Math.random() * items.length)];
        const slot3 = items[Math.floor(Math.random() * items.length)];

        const msg = await message.reply(`🎰 **[ ${spinEmoji} | ${spinEmoji} | ${spinEmoji} ]** 🎰\n${spinText}`);

        await sleep(700);
        await msg.edit(`🎰 **[ ${slot1} | ${spinEmoji} | ${spinEmoji} ]** 🎰\n${spinText}`);

        await sleep(700);
        await msg.edit(`🎰 **[ ${slot1} | ${slot2} | ${spinEmoji} ]** 🎰\n${spinText}`);

        await sleep(700);
        const board = `🎰 **[ ${slot1} | ${slot2} | ${slot3} ]** 🎰`;

        if (slot1 === slot2 && slot2 === slot3) {
          const winnings = bet * 5;
          const freshUser = await getUser(message.author.id, message.author.username);
          freshUser.balance += bet + winnings;
          await freshUser.save();
          return msg.edit(
            L(
              user,
              `${board}\n🔥 **JACKPOT! (5x)** ၃ ခုလုံး တူသွားလို့ **+${winnings.toLocaleString()} coins** အနိုင်ရရှိပါတယ်!`,
              `${board}\n🔥 **JACKPOT! (5x)** All 3 matched! You won **+${winnings.toLocaleString()} coins**!`
            )
          );
        }

        if (slot1 === slot2 || slot2 === slot3 || slot1 === slot3) {
          const winnings = Math.floor(bet * 1.5);
          const freshUser = await getUser(message.author.id, message.author.username);
          freshUser.balance += bet + winnings;
          await freshUser.save();
          return msg.edit(
            L(
              user,
              `${board}\n✨ **2 Match! (1.5x)** ၂ ခု တူသွားလို့ **+${winnings.toLocaleString()} coins** အနိုင်ရရှိပါတယ်!`,
              `${board}\n✨ **2 Match! (1.5x)** Two matched! You won **+${winnings.toLocaleString()} coins**!`
            )
          );
        }

        return msg.edit(
          L(
            user,
            `${board}\n💸 ဘာမှ မတူလို့ **-${bet.toLocaleString()} coins** ရှုံးသွားပါတယ်။`,
            `${board}\n💸 No matches! You lost **-${bet.toLocaleString()} coins**.`
          )
        );
      } finally {
        activeGambling.delete(message.author.id);
      }
    },
  },
];