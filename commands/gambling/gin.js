const { bridge: legacyDrain } = require('../../utils/legacyDrain');
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');

const { randomInt } = require('node:crypto');

const { User } = require('../../models/User');

const {
  activeGambling,
  sleep,
  validateBet,
} = require('../../utils/gamblingState');

const {
  L,
  isEn,
} = require('../../utils/i18n');

const EPHEMERAL_FLAG =
  MessageFlags?.Ephemeral ?? 64;

const PICK_TIMEOUT = 30000;
const INFO_TIMEOUT = 60000;
const ROLL_DELAY = 1200;

// ==========================================
// GIN ANIMALS
// ==========================================

const GIN_ANIMALS = [
  {
    id: 'tiger',
    emoji: '🐯',
    name: 'ကျား',
    enName: 'Tiger',
    aliases: ['tiger', 't', 'ကျား'],
  },
  {
    id: 'rooster',
    emoji: '🐓',
    name: 'ကြက်',
    enName: 'Rooster',
    aliases: [
      'rooster', 'chicken',
      'r', 'c', 'ကြက်',
    ],
  },
  {
    id: 'fish',
    emoji: '🐟',
    name: 'ငါး',
    enName: 'Fish',
    aliases: ['fish', 'f', 'ငါး'],
  },
  {
    id: 'crab',
    emoji: '🦀',
    name: 'ဂဏန်း',
    enName: 'Crab',
    aliases: ['crab', 'cr', 'ဂဏန်း'],
  },
  {
    id: 'shrimp',
    emoji: '🦐',
    name: 'ပုစွန်',
    enName: 'Shrimp',
    aliases: [
      'shrimp', 'prawn',
      's', 'p', 'ပုစွန်',
    ],
  },
  {
    id: 'gourd',
    emoji: '🍐',
    name: 'ဘူးသီး',
    enName: 'Gourd',
    aliases: [
      'gourd', 'calabash',
      'g', 'b', 'ဘူးသီး',
    ],
  },
];

// ==========================================
// ANIMAL HELPERS
// ==========================================

function getAnimalName(animal, target) {
  return isEn(target)
    ? animal.enName
    : animal.name;
}

function getAnimalLabel(animal, target) {
  return `${animal.emoji} ${getAnimalName(animal, target)}`;
}

function findGinAnimal(raw) {
  if (!raw) return null;

  const q = String(raw)
    .trim()
    .toLowerCase();

  return GIN_ANIMALS.find(
    animal => animal.aliases.includes(q)
  ) || null;
}

// ==========================================
// GIN RULES
// ==========================================

function getGinRulesText(target) {
  return L(
    target,

    'ℹ️ **ခြောက်ကောင်ဂျင် ကစားနည်း**\n\n' +
    '🐯 ကျား • 🐓 ကြက် • 🐟 ငါး\n' +
    '🦀 ဂဏန်း • 🦐 ပုစွန် • 🍐 ဘူးသီး\n\n' +
    '• ၁ ကောင်တူ = **1x အမြတ်**\n' +
    '• ၂ ကောင်တူ = **2x အမြတ်**\n' +
    '• ၃ ကောင်တူ = **5x JACKPOT!**\n' +
    '• တစ်ကောင်မှ မတူပါက လောင်းကြေးဆုံးရှုံးပါမည်။\n\n' +
    '**Commands:**\n' +
    '`Kgin 1000`\n' +
    '`Kgin 1000 tiger`\n' +
    '`Kgin tiger 1000`',

    'ℹ️ **How to Play 6-Animal Gin**\n\n' +
    '🐯 Tiger • 🐓 Rooster • 🐟 Fish\n' +
    '🦀 Crab • 🦐 Shrimp • 🍐 Gourd\n\n' +
    '• 1 match = **1x profit**\n' +
    '• 2 matches = **2x profit**\n' +
    '• 3 matches = **5x JACKPOT!**\n' +
    '• No matches = Lose your bet.\n\n' +
    '**Commands:**\n' +
    '`Kgin 1000`\n' +
    '`Kgin 1000 tiger`\n' +
    '`Kgin tiger 1000`'
  );
}

// ==========================================
// SECURE RANDOM GIN DICE
// ==========================================

function rollFairGinDie() {
  return GIN_ANIMALS[
    randomInt(GIN_ANIMALS.length)
  ];
}

function rollThreeGinDice() {
  return [
    rollFairGinDie(),
    rollFairGinDie(),
    rollFairGinDie(),
  ];
}

// ==========================================
// ORIGINAL PROFIT CALCULATION
// ==========================================

function calculateProfit(bet, matches) {
  switch (matches) {
    case 1:
      return bet;

    case 2:
      return bet * 2;

    case 3:
      return bet * 5;

    default:
      return -bet;
  }
}

// ==========================================
// ATOMIC BALANCE UPDATE
// ==========================================

async function settleGin(
  userId,
  bet,
  profit
) {
  if (
    !Number.isSafeInteger(bet) ||
    !Number.isSafeInteger(profit) ||
    bet <= 0 ||
    profit < -bet ||
    profit > bet * 5
  ) {
    throw new Error(
      'Invalid Gin settlement'
    );
  }

  const result = await User.updateOne(
    {
      userId,

      isBanned: {
        $ne: true,
      },

      balance: {
        $gte: bet,

        $lte:
          Number.MAX_SAFE_INTEGER -
          Math.max(profit, 0),
      },
    },

    {
      $inc: {
        balance: profit,
      },
    }
  );

  return result.matchedCount === 1;
}

// ==========================================
// PRIVATE INTERACTION REPLY
// ==========================================

async function privateReply(
  interaction,
  content
) {
  try {
    const payload = {
      content,
      flags: EPHEMERAL_FLAG,
    };

    if (
      interaction.deferred ||
      interaction.replied
    ) {
      await interaction.followUp(payload);

    } else {
      await interaction.reply(payload);
    }

  } catch (err) {
    console.error(
      '[Gin] Private Reply:',
      err
    );
  }
}

// ==========================================
// SAFE MESSAGE EDIT
// ==========================================

async function safeEdit(msg, payload) {
  if (!msg) return false;

  try {
    await msg.edit(payload);

    return true;

  } catch (err) {
    console.error(
      '[Gin] Message Edit:',
      err
    );

    return false;
  }
}

// ==========================================
// PUBLISH RESULT WITH FALLBACK
// ==========================================

async function publishResult(
  message,
  gameMsg,
  payload
) {
  if (
    gameMsg &&
    await safeEdit(gameMsg, payload)
  ) {
    return gameMsg;
  }

  try {
    return await message.reply(payload);

  } catch (err) {
    console.error(
      '[Gin] Fallback Reply:',
      err
    );

    return null;
  }
}

// ==========================================
// INFORMATION BUTTON
// ==========================================

function buildInfoRow(customId) {
  return new ActionRowBuilder()
    .addComponents(
      new ButtonBuilder()
        .setCustomId(customId)
        .setEmoji('ℹ️')
        .setStyle(ButtonStyle.Secondary)
    );
}

// ==========================================
// RESULT INFORMATION COLLECTOR
// ==========================================

function attachResultInfoCollector(msg) {
  if (
    !msg ||
    typeof msg.createMessageComponentCollector
      !== 'function'
  ) {
    return;
  }

  const collector =
    legacyDrain.createCollector(msg, {
      time: INFO_TIMEOUT,

      filter: i =>
        i.customId === 'gin_next_info',
    });

  legacyDrain.on(collector, 'collect', i => {
    void privateReply(
      i,
      getGinRulesText(i.user.id)
    );
  });

  legacyDrain.on(collector, 'end', () => {
    void safeEdit(msg, {
      components: [],
    });
  });
}

// ==========================================
// BUILD ANIMAL SELECTION
// ==========================================

function buildAnimalRows(user) {
  const makeButton = animal =>
    new ButtonBuilder()
      .setCustomId(`gin_${animal.id}`)

      .setLabel(
        getAnimalLabel(animal, user)
      )

      .setStyle(
        ButtonStyle.Secondary
      );

  const row1 =
    new ActionRowBuilder()
      .addComponents(
        GIN_ANIMALS
          .slice(0, 3)
          .map(makeButton)
      );

  const row2 =
    new ActionRowBuilder()
      .addComponents(
        GIN_ANIMALS
          .slice(3, 6)
          .map(makeButton)
      );

  return [
    row1,
    row2,
    buildInfoRow('gin_info'),
  ];
}

// ==========================================
// ANIMAL SELECTION COLLECTOR
// ==========================================

async function waitForAnimal(
  pickMsg,
  uid,
  user,
  payload
) {
  const collector =
    legacyDrain.createCollector(pickMsg, {
      time: PICK_TIMEOUT,
    });

  let claimed = false;

  const selection =
    new Promise(resolve => {

      legacyDrain.on(collector, 'collect', i => {

        // Information button

        if (i.customId === 'gin_info') {
          void privateReply(
            i,
            getGinRulesText(i.user.id)
          );

          return;
        }

        // Unauthorized player

        if (i.user.id !== uid) {
          void privateReply(
            i,

            L(
              i.user.id,
              '❌ ဒါက သင့်ရဲ့ ဂျင်ပွဲ မဟုတ်ပါဘူး!',
              '❌ This is not your Gin game!'
            )
          );

          return;
        }

        // Double click protection

        if (claimed || collector.ended) {
          void privateReply(
            i,

            L(
              user,
              '⏳ ရွေးချယ်ပြီးသား ဖြစ်ပါတယ်။',
              '⏳ You already picked.'
            )
          );

          return;
        }

        const animal =
          GIN_ANIMALS.find(
            a =>
              i.customId === `gin_${a.id}`
          );

        if (!animal) {
          void privateReply(
            i,

            L(
              user,
              '❌ မှားယွင်းသော ရွေးချယ်မှု!',
              '❌ Invalid selection!'
            )
          );

          return;
        }

        // Claim before any asynchronous call

        claimed = true;

        return (async () => {

          try {
            // Acknowledge Discord first

            await i.deferUpdate();

            if (collector.ended) return resolve(null);
            collector.stop('picked');
            resolve(animal);

          } catch (err) {

            console.error(
              '[Gin] Selection Error:',
              err
            );

            if (!collector.ended) {
              collector.stop('error');
            }

            resolve(null);
          }
        })();
      });

      legacyDrain.on(collector, 'end', () => {
        if (!claimed) {
          resolve(null);
        }
      });
    });

  // Enable buttons after collector exists

  try {
    await pickMsg.edit(payload);

  } catch (err) {

    console.error(
      '[Gin] Enable Buttons:',
      err
    );

    if (!collector.ended) {
      collector.stop('error');
    }
  }

  return selection;
}

// ==========================================
// PLAY GIN ROUND
// ==========================================

async function playGinRound(
  message,
  gameMsg,
  user,
  bet,
  chosenAnimal
) {
  const uid = message.author.id;

  let settlementAttempted = false;

  try {

    // ======================================
    // FRESH BALANCE VALIDATION
    // ======================================

    const freshUser =
      await User.findOne({
        userId: uid,
      })
        .select('balance isBanned')
        .lean();

    if (
      !freshUser ||
      freshUser.isBanned ||

      !Number.isSafeInteger(
        freshUser.balance
      ) ||

      freshUser.balance < bet
    ) {
      await publishResult(
        message,
        gameMsg,

        {
          content: L(
            user,
            '❌ လက်ကျန်ငွေ မလုံလောက်ပါ သို့မဟုတ် ကစားခွင့်မရှိပါ။',
            '❌ Insufficient balance or game unavailable.'
          ),

          embeds: [],
          components: [],
        }
      );

      return;
    }

    const chosenLabel =
      getAnimalLabel(
        chosenAnimal,
        user
      );

    // ======================================
    // ROLLING ANIMATION
    // ======================================

    const spinningPayload = {
      content: L(
        user,

        `🎲 **${chosenLabel}** ကို **${bet.toLocaleString()} coins** လောင်းပြီး ခြောက်ကောင်ဂျင် ခေါက်လိုက်ပါပြီ...\n` +
        '**[ 🔄 | 🔄 | 🔄 ]** *အံစာ ၃ လုံး လှိမ့်နေပါသည်...*',

        `🎲 Bet **${bet.toLocaleString()} coins** on **${chosenLabel}**.\n` +
        '**[ 🔄 | 🔄 | 🔄 ]** *Rolling 3 dice...*'
      ),

      embeds: [],
      components: [],
    };

    if (gameMsg) {
      await gameMsg.edit(
        spinningPayload
      );

    } else {
      gameMsg = await message.reply(
        spinningPayload
      );
    }

    await sleep(ROLL_DELAY);

    // ======================================
    // GENERATE FAIR RESULT
    // ======================================

    const rolls =
      rollThreeGinDice();

    const matches =
      rolls.filter(
        animal =>
          animal.id === chosenAnimal.id
      ).length;

    const profit =
      calculateProfit(
        bet,
        matches
      );

    const board =
      '🎲 **[ ' +

      rolls.map(
        animal =>
          getAnimalLabel(animal, user)
      ).join(' | ') +

      ' ]**';

    // ======================================
    // SINGLE ATOMIC SETTLEMENT
    // ======================================

    settlementAttempted = true;

    const settled =
      await settleGin(
        uid,
        bet,
        profit
      );

    if (!settled) {

      await publishResult(
        message,
        gameMsg,

        {
          content: L(
            user,

            '❌ လက်ကျန်ငွေ သို့မဟုတ် ကစားသမားအခြေအနေ ပြောင်းလဲသွားသဖြင့် ပွဲပျက်ပြယ်ပါသည်။',

            '❌ Round cancelled. Balance or player status changed.'
          ),

          embeds: [],
          components: [],
        }
      );

      return;
    }

    // ======================================
    // BUILD RESULT
    // ======================================

    let resultText;

    if (matches > 0) {

      const jackpotNote =
        matches === 3
          ? ' 🔥 **(TRIPLE 5x JACKPOT!)**'
          : '';

      resultText = L(
        user,

        `${board}\n` +
        `🎉 **${chosenLabel} ${matches} ကောင် တူသွားပါတယ်!**${jackpotNote}\n` +
        `💰 **+${profit.toLocaleString()} coins** အနိုင်ရရှိပါတယ်!`,

        `${board}\n` +
        `🎉 **${chosenLabel} matched ${matches} time(s)!**${jackpotNote}\n` +
        `💰 You won **+${profit.toLocaleString()} coins**!`
      );

    } else {

      resultText = L(
        user,

        `${board}\n` +
        `💸 **${chosenLabel}** တစ်ကောင်မှ မပါသဖြင့် **-${bet.toLocaleString()} coins** ရှုံးသွားပါတယ်။`,

        `${board}\n` +
        `💸 No **${chosenLabel}** rolled! You lost **${bet.toLocaleString()} coins**.`
      );
    }

    // ======================================
    // DISPLAY FINAL RESULT
    // ======================================

    const resultMsg =
      await publishResult(
        message,
        gameMsg,

        {
          content: resultText,
          embeds: [],

          components: [
            buildInfoRow(
              'gin_next_info'
            ),
          ],
        }
      );

    attachResultInfoCollector(
      resultMsg
    );

  } catch (err) {

    console.error(
      '[Gin] Round Error:',
      err
    );

    const errorText =
      settlementAttempted

        ? L(
            user,

            '⚠️ ငွေပေးချေမှု အတည်မပြုနိုင်ပါ။ နောက်ထပ်မကစားမီ `kbal` ဖြင့် လက်ကျန်ငွေ စစ်ဆေးပါ။',

            '⚠️ Settlement not confirmed. Check your balance with `kbal` before playing again.'
          )

        : L(
            user,

            '⚠️ ပွဲမစတင်နိုင်ပါ။ Coins ဖြတ်ယူထားခြင်း မရှိပါ။',

            '⚠️ Round could not start. No coins deducted.'
          );

    await publishResult(
      message,
      gameMsg,

      {
        content: errorText,
        embeds: [],
        components: [],
      }
    );
  }
}

// ==========================================
// COMMAND EXPORT
// ==========================================

module.exports = [
  {
    names: [
      'gin',
      'kl',
      '6animal',
    ],

    async execute(
      message,
      args,
      user
    ) {
      const uid =
        message.author.id;

      // ====================================
      // LOCK SYSTEM COMPATIBILITY
      // ====================================

      if (
        typeof activeGambling.acquire
          !== 'function' ||

        typeof activeGambling.release
          !== 'function'
      ) {

        return message.reply(
          '⚠️ Update utils/gamblingState.js first.'
        );
      }

      // ====================================
      // ACTIVE GAME PROTECTION
      // ====================================

      if (activeGambling.has(uid)) {

        return message.reply(
          L(
            user,

            '🎲 သင်သည် အခြားလောင်းကစားပွဲတစ်ခု ကစားနေဆဲ ဖြစ်ပါတယ်!',

            '🎲 You already have an active gambling game!'
          )
        );
      }

      // ====================================
      // PARSE COMMAND
      // ====================================

      const safeArgs =
        Array.isArray(args)
          ? args
          : [];

      let betArg = safeArgs[0];

      let directAnimal =
        findGinAnimal(
          safeArgs[1]
        );

      if (findGinAnimal(safeArgs[0])) {

        directAnimal =
          findGinAnimal(
            safeArgs[0]
          );

        betArg = safeArgs[1];
      }

      // ====================================
      // VALIDATE BET
      // ====================================

      const { bet, error } =
        validateBet(
          betArg,

          user.balance,

          L(
            user,

            'ဥပမာ - `Kgin 1000` သို့မဟုတ် `Kgin 1000 tiger`',

            'e.g. `Kgin 1000` or `Kgin 1000 tiger`'
          ),

          user
        );

      if (error) {
        return message.reply(error);
      }

      // Invalid animal protection

      if (
        safeArgs.length > 1 &&
        !directAnimal
      ) {

        return message.reply(
          getGinRulesText(user)
        );
      }

      // ====================================
      // ACQUIRE GAME LOCK
      // ====================================

      const token =
        activeGambling.acquire(uid);

      if (!token) {

        return message.reply(
          L(
            user,

            '⏳ အခြားပွဲ ရှိနေပါသည်။',

            '⏳ Another game is active.'
          )
        );
      }

      let gameMsg = null;

      try {

        // ==================================
        // DIRECT BET MODE
        // ==================================

        if (directAnimal) {

          return await playGinRound(
            message,
            null,
            user,
            bet,
            directAnimal
          );
        }

        // ==================================
        // ANIMAL SELECTION EMBED
        // ==================================

        const pickEmbed =
          new EmbedBuilder()
            .setColor('#1ABC9C')

            .setTitle(
              L(
                user,

                `🎲 ခြောက်ကောင်ဂျင် — ${bet.toLocaleString()} coins`,

                `🎲 6-Animal Gin — ${bet.toLocaleString()} coins`
              )
            )

            .setDescription(
              L(
                user,

                'လောင်းမည့် အကောင်ကို အောက်ပါခလုတ်များမှ ရွေးချယ်ပါ။\n' +
                '⏳ **၃၀ စက္ကန့်အတွင်း**\n\n' +
                '• ၁ ကောင်တူ = **1x**\n' +
                '• ၂ ကောင်တူ = **2x**\n' +
                '• ၃ ကောင်တူ = **5x JACKPOT!**',

                'Choose an animal below.\n' +
                '⏳ **Within 30 seconds**\n\n' +
                '• 1 match = **1x**\n' +
                '• 2 matches = **2x**\n' +
                '• 3 matches = **5x JACKPOT!**'
              )
            );

        gameMsg = await message.reply({
          embeds: [pickEmbed],
          components: [],
        });

        // ==================================
        // WAIT FOR ANIMAL SELECTION
        // ==================================

        const chosenAnimal =
          await waitForAnimal(
            gameMsg,
            uid,
            user,

            {
              embeds: [pickEmbed],

              components:
                buildAnimalRows(user),
            }
          );

        // ==================================
        // TIMEOUT / FAILED SELECTION
        // ==================================

        if (!chosenAnimal) {

          await safeEdit(
            gameMsg,

            {
              content: L(
                user,

                '⏳ အချိန်စေ့ခြင်း သို့မဟုတ် ရွေးချယ်မှု အတည်မပြုနိုင်ခြင်းကြောင့် ပွဲပျက်ပြယ်ပါသည်။ Coins မဆုံးရှုံးပါ။',

                '⏳ Selection expired or failed. Game cancelled. No coins deducted.'
              ),

              embeds: [],
              components: [],
            }
          );

          return;
        }

        // ==================================
        // PLAY SELECTED ANIMAL
        // ==================================

        return await playGinRound(
          message,
          gameMsg,
          user,
          bet,
          chosenAnimal
        );

      } catch (err) {

        console.error(
          '[Gin] Command Error:',
          err
        );

        await publishResult(
          message,
          gameMsg,

          {
            content: L(
              user,

              '⚠️ ခြောက်ကောင်ဂျင် ပွဲစတင်၍မရပါ။',

              '⚠️ Could not start the Gin game.'
            ),

            embeds: [],
            components: [],
          }
        );

      } finally {

        // ==================================
        // RELEASE ONLY OWN GAME LOCK
        // ==================================

        activeGambling.release(
          uid,
          token
        );
      }
    },
  },
];