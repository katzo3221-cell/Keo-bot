const { bridge: legacyDrain } = require('../../utils/legacyDrain');
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');
const { getUser, addProfileExp, updateQuestProgress } = require('../../models/User');
const ANIMALS = require('../../data/animals');
const {
  rollRandomItem,
  receiveDroppedItem,
  getActiveHuntItems,
  consumeActiveHuntItems,
} = require('../../data/shopItems');
const { getTodayMyanmarDate } = require('../../utils/helpers');
const {
  DIVINE_SHINE,
  CELESTIAL_SHINE,
  getAnimalMeta,
  syncCollection,
  syncZooStats,
} = require('../../utils/huntingHelper');
const { L } = require('../../utils/i18n');
const { getLuck, applyLuck } = require('../../utils/luck');

const EPHEMERAL_FLAG = MessageFlags?.Ephemeral ?? 64;

// Anti-Macro Verification (AMV) ခလုတ်စစ်ဆေးမှု ပေးပို့ခြင်း
async function sendAmvChallenge(message, user) {
  const pool = ['🐶', '🐱', '🦊', '🐻', '🐼', '🦁', '🐸', '🐵', '🐧', '🦄', '🐉', '🐢'];
  const shuffled = [...pool].sort(() => Math.random() - 0.5).slice(0, 4);
  const targetEmoji = shuffled[Math.floor(Math.random() * shuffled.length)];

  const amvEmbed = new EmbedBuilder()
    .setColor('#E67E22')
    .setTitle('🛡️ Anti-Macro Verification (AMV)')
    .setDescription(
      L(
        user,
        `**${message.author.username}** သည် အမဲလိုက်မှု **အကြိမ် ၁၀၀** ပြည့်သွားပါပြီ!\n` +
        `Auto-Typer / Macro မဟုတ်ကြောင်း အတည်ပြုရန် အောက်ပါခလုတ်များထဲမှ **【 ${targetEmoji} 】** ကို နှိပ်ပါ —\n` +
        `*(၆၀ စက္ကန့်အတွင်း နှိပ်ပေးပါ)*`,
        `**${message.author.username}** has reached **100 hunts**!\n` +
        `To verify you are not using a macro, click **【 ${targetEmoji} 】** below —\n` +
        `*(You have 60 seconds)*`
      )
    );

  const row = new ActionRowBuilder().addComponents(
    shuffled.map((emoji, idx) =>
      new ButtonBuilder()
        .setCustomId(`amv_${idx}_${emoji === targetEmoji ? 'ok' : 'no'}`)
        .setEmoji(emoji)
        .setStyle(ButtonStyle.Secondary)
    )
  );

  const promptMsg = await message.reply({ embeds: [amvEmbed], components: [row] });
  const collector = legacyDrain.createCollector(promptMsg, { time: 60000 });

  legacyDrain.on(collector, 'collect', async (i) => {
    try {
      if (i.user.id !== message.author.id) {
        return i.reply({
          content: L(
            i.user.id,
            '❌ ဒါက သင့်ရဲ့ Verification စစ်ဆေးမှု မဟုတ်ပါဘူး!',
            '❌ This verification check is not for you!'
          ),
          flags: EPHEMERAL_FLAG,
        });
      }

      if (i.customId.endsWith('_ok')) {
        const freshUser = await getUser(message.author.id, message.author.username);
        freshUser.amvLocked = false;
        freshUser.huntCount = 0;
        await freshUser.save();

        collector.stop('verified');
        const passEmbed = new EmbedBuilder()
          .setColor('#2ECC71')
          .setTitle(L(freshUser, '✅ အတည်ပြုမှု အောင်မြင်ပါသည်!', '✅ Verification Passed!'))
          .setDescription(
            L(
              freshUser,
              `ကျေးဇူးတင်ပါတယ် **${message.author.username}**! ဆက်လက်၍ \`Kh\` ရိုက်ပြီး အမဲလိုက်နိုင်ပါပြီ။`,
              `Thank you **${message.author.username}**! You can continue hunting with \`Kh\`.`
            )
          );
        return i.update({ embeds: [passEmbed], components: [] });
      }

      collector.stop('wrong');
      const failEmbed = new EmbedBuilder()
        .setColor('#E74C3C')
        .setTitle(L(user, '❌ ခလုတ်ရွေးချယ်မှု မှားယွင်းနေပါသည်!', '❌ Wrong Button Selected!'))
        .setDescription(
          L(
            user,
            `**【 ${targetEmoji} 】** ကို နှိပ်ရမည်ဖြစ်ပါသည်။ \`Kh\` ပြန်ရိုက်ပြီး ထပ်မံအတည်ပြုပါ။`,
            `You needed to click **【 ${targetEmoji} 】**. Type \`Kh\` again to retry verification.`
          )
        );
      return i.update({ embeds: [failEmbed], components: [] });
    } catch (err) {
      console.error('AMV Collect Error:', err);
    }
  });

  legacyDrain.on(collector, 'end', async (_, reason) => {
    if (reason === 'time') {
      const timeoutEmbed = new EmbedBuilder()
        .setColor('#95A5A6')
        .setTitle(L(user, '⏳ Verification အချိန်စေ့သွားပါပြီ', '⏳ Verification Expired'))
        .setDescription(
          L(
            user,
            'ဆက်လက်အမဲလိုက်လိုပါက `Kh` ပြန်ရိုက်ပြီး ခလုတ်နှိပ် အတည်ပြုပါ။',
            'Type `Kh` again to complete verification and resume hunting.'
          )
        );
      await promptMsg.edit({ embeds: [timeoutEmbed], components: [] }).catch(() => {});
    }
  });
}

// Active Items များကို Item ID မပါဘဲ Emoji + ကျန်အကြိမ်ရေသာ ပြသခြင်း
function buildActiveItemsLine(user) {
  const currentActive = getActiveHuntItems(user);
  const parts = [];

  for (const type of ['luck', 'extra', 'multiplier']) {
    const item = currentActive[type];
    if (!item) continue;
    const left =
      user.itemUses && user.itemUses[item.id] !== undefined
        ? user.itemUses[item.id]
        : item.maxUses;
    parts.push(`${item.emoji} \`[${left}/${item.maxUses}]\``);
  }

  return parts.length > 0 ? `\n⚔️ | ${parts.join('  ')}` : '';
}

module.exports = [
  // အမဲလိုက်ခြင်း (Khunt / Kh)
  {
    names: ['hunt', 'h'],
    async execute(message, args, user) {
      if (user.amvLocked) {
        return sendAmvChallenge(message, user);
      }

      const cost = 10;
      if (user.balance < cost) {
        return message.reply(
          L(
            user,
            `❌ အမဲလိုက်ဖို့ ကျည်ဆန်ဖိုး **${cost} coins** လိုအပ်ပါတယ်။`,
            `❌ You need **${cost} coins** to go hunting.`
          )
        );
      }

      const luck = await getLuck(user.userId);
      user.balance -= cost;

      const activeItems = getActiveHuntItems(user);
      const totalLuck = activeItems.luck ? activeItems.luck.luckBonus : 0;
      const extraCatch = activeItems.extra ? activeItems.extra.extraCatch : 0;
      const catchMultiplier = activeItems.multiplier ? activeItems.multiplier.catchMultiplier : 1;
      const catchCount = Math.min((1 + extraCatch) * catchMultiplier, 10);

      if (!user.zoo) user.zoo = {};
      const caughtSummary = {};

      const weightedAnimals = applyLuck(ANIMALS.map((animal) => {
        const { rank } = getAnimalMeta(animal);
        let multiplier = 1;
        if (['Mythical', 'Divine', 'Celestial'].includes(rank)) {
          multiplier = 1 + totalLuck * 0.015;
        } else if (rank === 'Legendary') {
          multiplier = 1 + totalLuck * 0.025;
        } else if (['Epic', 'Ultra Epic'].includes(rank)) {
          multiplier = 1 + totalLuck * 0.03;
        } else if (['Rare', 'Super Rare'].includes(rank)) {
          multiplier = 1 + totalLuck * 0.02;
        }
        return { animal, rank, weight: animal.chance * multiplier };
      }), luck.effect);

      const totalWeight = weightedAnimals.reduce((sum, item) => sum + item.weight, 0);

      for (let i = 0; i < catchCount; i++) {
        let roll = Math.random() * totalWeight;
        let cumulative = 0;
        let caught = weightedAnimals[0].animal;

        for (const item of weightedAnimals) {
          cumulative += item.weight;
          if (roll <= cumulative) {
            caught = item.animal;
            break;
          }
        }

        user.zoo[caught.name] = (user.zoo[caught.name] || 0) + 1;
        if (!caughtSummary[caught.name]) {
          const meta = getAnimalMeta(caught);
          caughtSummary[caught.name] = {
            emoji: caught.emoji,
            rank: meta.rank,
            count: 0,
          };
        }
        caughtSummary[caught.name].count += 1;
      }

      user.markModified('zoo');
      syncCollection(user);
      syncZooStats(user);
      updateQuestProgress(user, 'hunt', 1);

      let hasDivine = false;
      let hasCelestial = false;

      // Rank Emoji နှင့် ID မပါဘဲ အကောင် Emoji သီးသန့် ပြသခြင်း
      const caughtListText = Object.values(caughtSummary)
        .map((data) => {
          const qty = data.count > 1 ? `×${data.count}` : '';
          if (data.rank === 'Celestial') {
            hasCelestial = true;
            return `${CELESTIAL_SHINE}『 ${data.emoji} 』${CELESTIAL_SHINE}${qty}`;
          }
          if (data.rank === 'Divine') {
            hasDivine = true;
            return `${DIVINE_SHINE}【 ${data.emoji} 】${DIVINE_SHINE}${qty}`;
          }
          return `${data.emoji}${qty}`;
        })
        .join(' ');

      let rareBannerText = '';
      if (hasCelestial) {
        rareBannerText += L(
          user,
          `\n${CELESTIAL_SHINE} **CELESTIAL ဖမ်းမိပါပြီ!!** ${CELESTIAL_SHINE}`,
          `\n${CELESTIAL_SHINE} **YOU CAUGHT A CELESTIAL!!** ${CELESTIAL_SHINE}`
        );
      }
      if (hasDivine) {
        rareBannerText += L(
          user,
          `\n${DIVINE_SHINE} **DIVINE ဖမ်းမိပါပြီ!** ${DIVINE_SHINE}`,
          `\n${DIVINE_SHINE} **YOU CAUGHT A DIVINE!** ${DIVINE_SHINE}`
        );
      }

      const todayStr = getTodayMyanmarDate();
      if (user.dailyHuntItemDate !== todayStr) {
        user.dailyHuntItemDate = todayStr;
        user.dailyHuntItemCount = 0;
      }

      let foundItemText = '';
      if (user.dailyHuntItemCount < 3 && Math.random() < 0.15) {
        const foundItem = rollRandomItem();
        const dropResult = receiveDroppedItem(user, foundItem);
        user.dailyHuntItemCount += 1;
        const statusNote = dropResult.equipped
          ? L(
              user,
              `*(တပ်ဆင်ပြီး — **${dropResult.uses}** ကြိမ်)*`,
              `*(Equipped — **${dropResult.uses}** uses)*`
            )
          : L(user, '*(အိတ်ထဲသိမ်းပြီး)*', '*(Stored)*');
        foundItemText = L(
          user,
          `\n🎒 | ${foundItem.emoji} ရှာတွေ့ပါတယ်! ${statusNote} \`(${user.dailyHuntItemCount}/3)\``,
          `\n🎒 | Found ${foundItem.emoji}! ${statusNote} \`(${user.dailyHuntItemCount}/3)\``
        );
      }

      const brokenItemText = consumeActiveHuntItems(user, activeItems);
      const activeLine = buildActiveItemsLine(user);
      const expRes = addProfileExp(user, 10);

      user.huntCount = (user.huntCount || 0) + 1;
      let triggeredAmv = false;
      if (user.huntCount >= 100) {
        user.amvLocked = true;
        user.huntCount = 0;
        triggeredAmv = true;
      }

      await user.save();

      await message.reply(
        `🏹 | **${message.author.username}** ➔ ${caughtListText}${activeLine}${rareBannerText}${foundItemText}${brokenItemText}${expRes.levelUpText}`
      );

      if (triggeredAmv) {
        await sendAmvChallenge(message, user);
      }
    },
  },
];
