const { addProfileExp } = require('../../models/User');
const ANIMALS = require('../../data/animals');
const {
  CRATE_CODE,
  CRATE_EMOJI,
  SHOP_ITEMS,
  receiveDroppedItem,
} = require('../../data/shopItems');
const { getAnimalMeta, syncCollection, syncZooStats } = require('../../utils/huntingHelper');
const { L } = require('../../utils/i18n');

module.exports = [
  // Lucky Crate ဖွင့်လှစ်ခြင်း (Kopen 000 [qty/all] / Klc [qty/all])
  {
    names: ['open', 'box', 'lc'],
    async execute(message, args, user) {
      const ownedCrates = user.boxes || 0;
      if (ownedCrates <= 0) {
        return message.reply(
          L(
            user,
            `🎁 ဖွင့်စရာ \`${CRATE_CODE}\` ${CRATE_EMOJI} မရှိသေးပါဘူး! \`Kdaily\`၊ \`Kprofile\` Level တက်ခြင်း နှင့် \`Kbattle\` အောင်ပွဲများမှ ရရှိနိုင်ပါတယ်။`,
            `🎁 You have no \`${CRATE_CODE}\` ${CRATE_EMOJI} to open! Earn them from \`Kdaily\`, \`Kprofile\` level ups, and \`Kbattle\` wins.`
          )
        );
      }

      let qtyArg = args[0]?.toLowerCase();
      if (['000', '0', 'lc', 'lucky', 'crate', 'crates', 'box'].includes(qtyArg)) {
        qtyArg = args[1]?.toLowerCase();
      }

      let openCount = 1;
      if (qtyArg === 'all') {
        openCount = ownedCrates;
      } else if (qtyArg !== undefined) {
        openCount = parseInt(qtyArg, 10);
        if (isNaN(openCount) || openCount <= 0) {
          return message.reply(
            L(
              user,
              `❌ ဖွင့်မယ့် အရေအတွက် မှန်ကန်စွာ ထည့်ပါ! (ဥပမာ - \`Kopen ${CRATE_CODE} 3\` သို့မဟုတ် \`Kopen ${CRATE_CODE} all\`)`,
              `❌ Enter a valid amount to open! (e.g. \`Kopen ${CRATE_CODE} 3\` or \`Kopen ${CRATE_CODE} all\`)`
            )
          );
        }
        if (openCount > ownedCrates) {
          return message.reply(
            L(
              user,
              `❌ သင့်မှာ \`${CRATE_CODE}\` ${CRATE_EMOJI} စုစုပေါင်း **${ownedCrates} လုံး** ပဲ ရှိပါတယ်။`,
              `❌ You only have **${ownedCrates}** \`${CRATE_CODE}\` ${CRATE_EMOJI}.`
            )
          );
        }
      }

      user.boxes -= openCount;

      let totalCoinsWon = 0;
      let totalRawExpWon = 0;
      const wonAnimals = {};
      const wonItems = {};

      const rarePool = ANIMALS.filter((a) => !['Common', 'Uncommon'].includes(getAnimalMeta(a).rank));
      const poolWeight = rarePool.reduce((sum, a) => sum + a.chance, 0);
      const highRankItems = SHOP_ITEMS.filter((i) => i.rank >= 4);

      for (let k = 0; k < openCount; k++) {
        const roll = Math.random();

        if (roll < 0.40) {
          totalCoinsWon += Math.floor(Math.random() * 3001) + 1000;
        } else if (roll < 0.70) {
          totalRawExpWon += Math.floor(Math.random() * 121) + 80;
        } else if (roll < 0.90) {
          let boxRoll = Math.random() * poolWeight;
          let acc = 0;
          let prizeAnimal = rarePool[0];
          for (const a of rarePool) {
            acc += a.chance;
            if (boxRoll <= acc) {
              prizeAnimal = a;
              break;
            }
          }
          if (!user.zoo) user.zoo = {};
          user.zoo[prizeAnimal.name] = (user.zoo[prizeAnimal.name] || 0) + 1;
          user.markModified('zoo');

          if (!wonAnimals[prizeAnimal.id]) {
            const meta = getAnimalMeta(prizeAnimal);
            wonAnimals[prizeAnimal.id] = {
              emoji: prizeAnimal.emoji,
              rankEmoji: meta.rankEmoji,
              count: 0,
            };
          }
          wonAnimals[prizeAnimal.id].count += 1;
        } else {
          const prizeItem = highRankItems[Math.floor(Math.random() * highRankItems.length)];
          receiveDroppedItem(user, prizeItem);
          if (!wonItems[prizeItem.code]) {
            wonItems[prizeItem.code] = {
              code: prizeItem.code,
              emoji: prizeItem.emoji,
              count: 0,
            };
          }
          wonItems[prizeItem.code].count += 1;
        }
      }

      if (totalCoinsWon > 0) {
        user.balance += totalCoinsWon;
      }

      let expSummaryLine = '';
      let levelUpText = '';
      if (totalRawExpWon > 0) {
        const expRes = addProfileExp(user, totalRawExpWon);
        const capNote = expRes.hitDailyLimit
          ? L(user, ' *(ယနေ့ 3,000 EXP Limit ပြည့်သွားပါပြီ)*', ' *(Daily 3,000 EXP limit reached)*')
          : expRes.addedExp < totalRawExpWon
            ? L(
                user,
                ` *(Daily Limit 3,000 ကြောင့် +${expRes.addedExp} EXP သာ ပေါင်းပေးထားပါသည်)*`,
                ` *(Capped at +${expRes.addedExp} EXP due to 3,000 daily limit)*`
              )
            : '';
        expSummaryLine = `✨ | **+${expRes.addedExp.toLocaleString()} Profile EXP**${capNote}`;
        levelUpText = expRes.levelUpText;
      }

      syncCollection(user);
      syncZooStats(user);
      await user.save();

      const rewardLines = [];
      if (totalCoinsWon > 0) {
        rewardLines.push(`💰 | **+${totalCoinsWon.toLocaleString()} coins**`);
      }
      if (expSummaryLine) {
        rewardLines.push(expSummaryLine);
      }

      const animalEntries = Object.values(wonAnimals);
      if (animalEntries.length > 0) {
        const aText = animalEntries
          .map((a) => `${a.rankEmoji}${a.emoji}${a.count > 1 ? `×${a.count}` : ''}`)
          .join('  ');
        rewardLines.push(`🐾 | ${aText}`);
      }

      const itemEntries = Object.values(wonItems);
      if (itemEntries.length > 0) {
        const iText = itemEntries
          .map((it) => `\`${it.code}\` ${it.emoji}${it.count > 1 ? `×${it.count}` : ''}`)
          .join('  ');
        rewardLines.push(`🎒 | ${iText}`);
      }

      let bodyText = rewardLines.join('\n');
      if (bodyText.length > 1700) {
        bodyText =
          bodyText.slice(0, 1650) +
          L(
            user,
            '\n... *(ဆုလက်ဆောင်များ အားလုံးကို အကောင့်ထဲသို့ ထည့်သွင်းပြီးပါပြီ)*',
            '\n... *(All rewards have been added to your account)*'
          );
      }

      return message.reply(
        L(
          user,
          `\`${CRATE_CODE}\` ${CRATE_EMOJI} **×${openCount}** ဖွင့်လှစ်လိုက်ရာ —\n${bodyText}${levelUpText}\n*(ကျန်ရှိ: \`${CRATE_CODE}\` ${CRATE_EMOJI} **×${user.boxes}**)*`,
          `Opened \`${CRATE_CODE}\` ${CRATE_EMOJI} **×${openCount}** —\n${bodyText}${levelUpText}\n*(Remaining: \`${CRATE_CODE}\` ${CRATE_EMOJI} **×${user.boxes}**)*`
        )
      );
    },
  },
];