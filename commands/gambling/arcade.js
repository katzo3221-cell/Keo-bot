const { randomInt } = require('node:crypto');
const { EmbedBuilder } = require('discord.js');

const { User } = require('../../models/User');

const {
  activeGambling,
  validateBet,
  sleep,
} = require('../../utils/gamblingState');

const { L } = require('../../utils/i18n');

// ==========================================
// RENDER FREE OPTIMIZATION
// ==========================================

const MAX_ROUNDS = 6;
const FRAME_DELAY = 1000;

let running = 0;

const fmt = n => n.toLocaleString('en-US');

const signed = n =>
  `${n > 0 ? '+' : ''}${fmt(n)}`;

const code = s =>
  '```\n' + s + '\n```';

const wrap = (n, size) =>
  ((n % size) + size) % size;

function choiceOf(raw, map) {
  const key = String(raw || '')
    .toLowerCase();

  return Object.hasOwn(map, key)
    ? map[key]
    : null;
}

// ==========================================
// DRAGON TIGER
// ==========================================

const cards = [
  'A', '2', '3', '4', '5',
  '6', '7', '8', '9', '10',
  'J', 'Q', 'K',
];

const suits = [
  '♠️', '♥️', '♦️', '♣️',
];

const card = n =>
  `${cards[n % 13]}${suits[Math.floor(n / 13)]}`;

const dragonTiger = {
  names: ['dt', 'dragontiger'],

  title: '🐉 Dragon Tiger 🐅',

  usage:
    '`kdt 100 d` | `kdt 100 t` | `kdt 100 tie`',

  rules:
    'Dragon / Tiger: 2x • Tie: 16x • A low, K high',

  parse(raw) {
    return choiceOf(raw, {
      d: 'dragon',
      dragon: 'dragon',
      t: 'tiger',
      tiger: 'tiger',
      tie: 'tie',
    });
  },

  label(c) {
    return {
      dragon: '🐉 Dragon',
      tiger: '🐅 Tiger',
      tie: '🤝 Tie',
    }[c];
  },

  roll(choice, bet) {

    // Secure random cards
    // No duplicate cards

    const d = randomInt(52);

    let t = randomInt(51);

    if (t >= d) t++;

    const a = d % 13;
    const b = t % 13;

    const winner =
      a === b
        ? 'tie'
        : a > b
          ? 'dragon'
          : 'tiger';

    function board(left, right) {
      return (
        '🐉 **Dragon**    vs    **Tiger** 🐅\n\n' +
        `**[ ${left} ]**        **[ ${right} ]**`
      );
    }

    return {
      frames: [
        board('🂠', '🂠'),

        board(
          card(d),
          '🂠'
        ),
      ],

      final:
        `${board(card(d), card(t))}\n\n` +
        `🏆 **${this.label(winner)}**`,

      net:
        choice === winner
          ? bet * (
              winner === 'tie'
                ? 15
                : 1
            )
          : -bet,
    };
  },
};

// ==========================================
// EUROPEAN ROULETTE
// ==========================================

const wheel = [
  0, 32, 15, 19, 4, 21, 2,
  25, 17, 34, 6, 27, 13, 36,
  11, 30, 8, 23, 10, 5, 24,
  16, 33, 1, 20, 14, 31, 9,
  22, 18, 29, 7, 28, 12,
  35, 3, 26,
];

const red = new Set([
  1, 3, 5, 7, 9, 12,
  14, 16, 18, 19, 21, 23,
  25, 27, 30, 32, 34, 36,
]);

function color(n) {
  if (n === 0) return '🟢';

  return red.has(n)
    ? '🔴'
    : '⚫';
}

// ==========================================
// ROULETTE ANIMATION
// ==========================================

function wheelBoard(index) {

  const strip = [-2, -1, 0, 1, 2]
    .map(offset => {

      const n = wheel[
        wrap(
          index + offset,
          wheel.length
        )
      ];

      return (
        color(n) +
        (
          offset === 0
            ? ` **[${n}]**`
            : ` ${n}`
        )
      );

    })
    .join('  ');

  return (
    `🎡 ${strip}\n\n` +
    '🎯 **[ ] = ball position**'
  );
}

const roulette = {
  names: ['roulette', 'roul'],

  title: '🎡 Roulette',

  usage:
    '`kroulette 100 red` | `kroulette 100 17`',

  rules:
    'Red / Black / Odd / Even / Low 1–18 / High 19–36: 2x\n' +
    'Exact 0–36: 36x • Zero is green',

  parse(raw) {

    const c = String(raw || '')
      .toLowerCase();

    if (
      /^(0|[1-9]|[12][0-9]|3[0-6])$/
        .test(c)
    ) {
      return c;
    }

    return choiceOf(c, {
      r: 'red',
      red: 'red',
      b: 'black',
      black: 'black',
      odd: 'odd',
      even: 'even',
      low: 'low',
      high: 'high',
    });
  },

  label(c) {

    return {
      red: '🔴 Red',
      black: '⚫ Black',
      odd: 'Odd',
      even: 'Even',
      low: '1–18',
      high: '19–36',

    }[c] || `Number ${c}`;
  },

  roll(choice, bet) {

    const index =
      randomInt(wheel.length);

    const n = wheel[index];

    const exact =
      /^\d+$/.test(choice);

    const win = exact

      ? Number(choice) === n

      : n !== 0 && ({
          red: red.has(n),
          black: !red.has(n),
          odd: n % 2 === 1,
          even: n % 2 === 0,
          low: n <= 18,
          high: n >= 19,
        })[choice];

    return {
      frames: [
        wheelBoard(index - 13),
        wheelBoard(index - 8),
        wheelBoard(index - 3),
      ],

      final:
        `${wheelBoard(index)}\n\n` +
        `🏁 **${color(n)} ${n}**`,

      net: win
        ? bet * (exact ? 35 : 1)
        : -bet,
    };
  },
};

// ==========================================
// PLINKO SETTINGS
// ==========================================

// Multipliers stored as integers
// Avoid floating point settlement errors

const mult10 = [
  100,
  30,
  10,
  8,
  5,
  8,
  10,
  30,
  100,
];

const multLabel = m =>
  `${m / 10}x`;

// ==========================================
// PLINKO ANIMATION
// ==========================================

function plinkoBoard(path, depth) {

  const lines = [];

  for (
    let row = 0;
    row <= 8;
    row++
  ) {

    const cells = Array.from(
      { length: row + 1 },

      (_, col) => {

        // Current ball position

        if (
          row === depth &&
          col === path[row]
        ) {
          return 'O';
        }

        // Previous ball positions

        if (
          row < depth &&
          col === path[row]
        ) {
          return '*';
        }

        // Empty peg

        return '.';
      }
    );

    const indent =
      ' '.repeat(
        (8 - row) * 2 + 1
      );

    lines.push(
      indent + cells.join('   ')
    );
  }

  // Multipliers under the board

  lines.push(
    mult10.map(m =>
      multLabel(m)
        .replace(/^0\./, '.')
        .padStart(3)
        .padEnd(4)
    )
      .join('')
      .trimEnd()
  );

  return (
    code(lines.join('\n')) +
    '\nO = ball  •  * = path'
  );
}

// ==========================================
// PLINKO GAME
// ==========================================

const plinko = {
  names: ['plinko'],

  title: '🔵 Plinko',

  usage: '`kplinko 100`',

  rules:
    '8 rows • Returns: 10x / 3x / 1x / 0.8x / 0.5x (mirrored)',

  parse(raw) {

    return raw === undefined
      ? 'drop'
      : null;
  },

  label() {
    return '🔵 Drop ball';
  },

  roll(choice, bet) {

    const path = [0];

    // Each step is independently
    // left or right with equal probability.

    for (let i = 0; i < 8; i++) {

      path.push(
        path[i] + randomInt(2)
      );
    }

    const slot = path[8];

    const m = mult10[slot];

    return {
      frames: [
        plinkoBoard(path, 0),

        plinkoBoard(path, 3),

        plinkoBoard(path, 6),
      ],

      final:
        `${plinkoBoard(path, 8)}\n\n` +
        `🎯 **Slot ${slot + 1} • ${multLabel(m)}**`,

      net:
        Math.floor(bet * m / 10) - bet,
    };
  },
};

// ==========================================
// SHARED GAME ENGINE
// ==========================================

function makeCommand(game) {

  return {
    names: game.names,

    async execute(
      message,
      args,
      user
    ) {

      const uid =
        message.author.id;

      const choice =
        game.parse(args[1]);

      // ====================================
      // VALIDATE BET
      // ====================================

      const { bet, error } =
        validateBet(
          args[0],
          user.balance,
          game.usage,
          user
        );

      if (error || choice === null) {

        return message.reply({
          content:
            `${error || ''}\n` +
            `${game.usage}\n` +
            game.rules,
        });
      }

      // ====================================
      // GLOBAL RESOURCE LIMIT
      // ====================================

      if (running >= MAX_ROUNDS) {

        return message.reply(
          L(
            user,

            '⏳ ပွဲများနေပါသည်။ ခဏနေမှ ပြန်စမ်းပါ။',

            '⏳ Arcade busy. Try again shortly.'
          )
        );
      }

      // ====================================
      // ACQUIRE PLAYER LOCK
      // ====================================

      const token =
        activeGambling.acquire(uid);

      if (!token) {

        return message.reply(
          L(
            user,

            '⏳ အခြားပွဲရှိနေပါသည်။',

            '⏳ Another game is active.'
          )
        );
      }

      running++;

      let msg = null;

      let attempted = false;

      let settled = false;

      let finalPayload = null;

      // ====================================
      // BUILD GAME EMBED
      // ====================================

      const heading =
        `💰 **${fmt(bet)} coins**  |  ` +
        game.label(choice);

      function payload(
        body,
        footer,
        tint
      ) {

        return {
          embeds: [

            new EmbedBuilder()

              .setTitle(game.title)

              .setColor(tint)

              .setDescription(
                `${heading}\n\n` +
                `${body}\n\n` +
                footer
              )

              .setFooter({
                text:
                  'Gross return (stake included) • ' +
                  game.rules.replace(/\n/g, ' • '),
              }),
          ],
        };
      }

      // ====================================
      // SAFE RESULT PUBLISHER
      // ====================================

      async function publish(data) {

        if (msg) {

          try {

            await msg.edit(data);

            return;

          } catch (e) {

            console.error(
              `[${game.names[0]}] Final edit:`,
              e
            );
          }
        }

        try {

          await message.reply(data);

        } catch (e) {

          console.error(
            `[${game.names[0]}] Final reply:`,
            e
          );
        }
      }

      try {

        // ==================================
        // GENERATE GAME RESULT
        // ==================================

        const outcome =
          game.roll(choice, bet);

        if (
          !Number.isSafeInteger(
            outcome.net
          ) ||

          outcome.net < -bet
        ) {

          throw new Error(
            'Invalid settlement'
          );
        }

        const moving = L(
          user,

          '⏳ လုပ်ဆောင်နေပါသည်…',

          '⏳ Round in progress…'
        );

        // ==================================
        // SEND FIRST FRAME
        // ==================================

        msg = await message.reply(
          payload(
            outcome.frames[0],
            moving,
            0x5865F2
          )
        );

        // ==================================
        // LIGHTWEIGHT ANIMATION
        // ==================================

        for (
          const frame of
          outcome.frames.slice(1)
        ) {

          await sleep(FRAME_DELAY);

          try {

            await msg.edit(
              payload(
                frame,
                moving,
                0x5865F2
              )
            );

          } catch (e) {

            console.error(
              `[${game.names[0]}] Animation edit:`,
              e
            );

            // Animation errors must not
            // crash the entire game.

            break;
          }
        }

        await sleep(FRAME_DELAY);

        // ==================================
        // PREPARE FINAL RESULT
        // ==================================

        const net = outcome.net;

        const result = net > 0

          ? L(
              user,
              '🎉 အနိုင်ရပါတယ်!',
              '🎉 You won!'
            )

          : net < 0

            ? L(
                user,
                '💸 ဆုံးရှုံးပါတယ်!',
                '💸 You lost!'
              )

            : L(
                user,
                '🤝 မူလလောင်းကြေး ပြန်ရပါတယ်။',
                '🤝 Stake returned.'
              );

        finalPayload = payload(

          outcome.final,

          `**${result}**\n` +
          `💰 Net: **${signed(net)} coins**\n` +
          `↩️ Return: **${fmt(bet + net)} coins**`,

          net > 0
            ? 0x2ECC71
            : net < 0
              ? 0xE74C3C
              : 0x95A5A6
        );

        // ==================================
        // ATOMIC DATABASE UPDATE
        // ==================================

        attempted = true;

        const updated =
          await User.updateOne(

            {
              userId: uid,

              isBanned: {
                $ne: true,
              },

              balance: {

                $gte: bet,

                $lte:
                  Number.MAX_SAFE_INTEGER -
                  Math.max(net, 0),
              },
            },

            {
              $inc: {
                balance: net,
              },
            }
          );

        settled =
          updated.matchedCount === 1;

        // ==================================
        // INSUFFICIENT BALANCE
        // ==================================

        if (!settled) {

          return await publish({
            content: L(
              user,

              '❌ လက်ကျန်ငွေ မလုံလောက်ပါ သို့မဟုတ် ကစားခွင့်မရှိပါ။ ပွဲပယ်ဖျက်သည်။',

              '❌ Balance insufficient or game unavailable. Round cancelled.'
            ),

            embeds: [],
          });
        }

        // ==================================
        // RENDER DEBUG LOG
        // ==================================

        console.log(
          `[${game.names[0]}] Settled`,

          {
            messageId: msg.id,
            userId: uid,
            net,
          }
        );

        // ==================================
        // DISPLAY FINAL RESULT
        // ==================================

        await publish(finalPayload);

      } catch (e) {

        console.error(
          `[${game.names[0]}] Round error:`,
          e
        );

        if (settled && finalPayload) {

          await publish(finalPayload);

        } else {

          await publish({

            content: attempted

              ? L(
                  user,

                  '⚠️ Coins အပြောင်းအလဲ အတည်မပြုနိုင်ပါ။ kbal ဖြင့် စစ်ဆေးပါ။',

                  '⚠️ Settlement uncertain. Check kbal.'
                )

              : L(
                  user,

                  '⚠️ ပွဲပျက်ပါသည်။ Coins မဖြတ်ထားပါ။',

                  '⚠️ Round cancelled. No coins deducted.'
                ),

            embeds: [],
          });
        }

      } finally {

        // ==================================
        // ALWAYS RELEASE LOCK AND MEMORY
        // ==================================

        activeGambling.release(
          uid,
          token
        );

        running--;
      }
    },
  };
}

// ==========================================
// EXPORT ALL THREE GAMES
// ==========================================

module.exports = [
  dragonTiger,
  roulette,
  plinko,
].map(makeCommand);