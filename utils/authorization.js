
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');

const {
  User,
  getUser,
} = require('../models/User');

const {
  L,
  setLangCache,
} = require('./i18n');

const {
  isOwner,
} = require('./helpers');

// ======================================
// CONFIGURATION
// ======================================

const RULES_VERSION = 1;
const STARTER_COINS = 50000;

const AUTH_COMMANDS = [
  'start',
  'rules',
  'authorize',
  'auth',
];

const PREFIX = 'keo_rules:';

const NO_MENTIONS = {
  parse: [],
  repliedUser: false,
};

const EPHEMERAL =
  MessageFlags?.Ephemeral ?? 64;

// ======================================
// AUTHORIZATION STATUS
// ======================================

function isAuthorized(user) {
  return Boolean(
    user &&
    Number(user.rulesAcceptedVersion || 0) >= RULES_VERSION
  );
}

function authorizationRequired(user) {
  return L(
    user,
    '🔒 ထိုကစားသမားသည် `kauth` ဖြင့် စည်းမျဉ်းများကို အရင်လက်ခံရပါမည်။',
    '🔒 That player must accept the rules using `kauth` first.'
  );
}

// ======================================
// PENDING USER FILTER
// ======================================

function pendingFilter(userId) {
  return {
    userId,

    $or: [
      {
        rulesAcceptedVersion: {
          $lt: RULES_VERSION,
        },
      },
      {
        rulesAcceptedVersion: {
          $exists: false,
        },
      },
    ],

    ...(isOwner(userId)
      ? {}
      : {
          isBanned: {
            $ne: true,
          },
        }),
  };
}

// ======================================
// PRIVATE BUTTON
// ======================================

function button(
  userId,
  action,
  label,
  style
) {
  return new ButtonBuilder()
    .setCustomId(
      `${PREFIX}${RULES_VERSION}:${userId}:${action}`
    )
    .setLabel(label)
    .setStyle(style);
}

// ======================================
// PUBLIC LANGUAGE BUTTON
// Every player can click this.
// ======================================

function publicButton(
  action,
  label,
  style
) {
  return new ButtonBuilder()
    .setCustomId(
      `${PREFIX}${RULES_VERSION}:public:${action}`
    )
    .setLabel(label)
    .setStyle(style);
}

// ======================================
// PUBLIC LANGUAGE MENU
// ======================================

function publicLanguagePayload() {
  const embed = new EmbedBuilder()
    .setColor('#7C5CFF')
    .setTitle(
      '✦ KEO • Choose Language / ဘာသာစကားရွေးပါ'
    )
    .setDescription([
      '🇲🇲 မြန်မာ — စည်းမျဉ်းများကို မြန်မာလို ဖတ်ရန်',
      '🇬🇧 English — Read the rules in English',
      '',
      '🔐 Player တစ်ယောက်ချင်းစီသည် မိမိအကောင့်အတွက် ကိုယ်တိုင် လက်ခံရပါမည်။',
      '',
      '🔐 Each player must accept the rules on their own account.',
      '',
      '🎁 Eligible new players receive 50,000 coins.',
      '',
      '1 / 2 • Language Selection',
    ].join('\n'))
    .setFooter({
      text: 'KEO • Player Authorization',
    });

  const row = new ActionRowBuilder()
    .addComponents(
      publicButton(
        'lang-mm',
        '🇲🇲 မြန်မာ',
        ButtonStyle.Primary
      ),
      publicButton(
        'lang-en',
        '🇬🇧 English',
        ButtonStyle.Primary
      )
    );

  return {
    embeds: [embed],
    components: [row],
    allowedMentions: NO_MENTIONS,
  };
}

// ======================================
// PRIVATE LANGUAGE MENU
// ======================================

function languagePayload(user, userId) {
  const embed = new EmbedBuilder()
    .setColor('#7C5CFF')
    .setTitle(
      '✦ KEO • Choose Language / ဘာသာစကားရွေးပါ'
    )
    .setDescription([
      '🇲🇲 မြန်မာ — စည်းမျဉ်းများကို မြန်မာလို ဖတ်ရန်',
      '🇬🇧 English — Read the rules in English',
      '',
      user.starterGrantPending === true
        ? '🎁 **50,000 coins** • Starter Reward'
        : '🔐 Existing Player',
      '',
      '1 / 2 • Language Selection',
    ].join('\n'))
    .setFooter({
      text: 'KEO • Player Authorization',
    });

  const row = new ActionRowBuilder()
    .addComponents(
      button(
        userId,
        'lang-mm',
        '🇲🇲 မြန်မာ',
        ButtonStyle.Primary
      ),
      button(
        userId,
        'lang-en',
        '🇬🇧 English',
        ButtonStyle.Primary
      )
    );

  return {
    embeds: [embed],
    components: [row],
    allowedMentions: NO_MENTIONS,
  };
}

// ======================================
// RULES MENU
// ======================================

function rulesPayload(user, userId) {
  const accepted = isAuthorized(user);

  const bonus =
    user.starterGrantPending === true;

  const lang =
    user.lang === 'en' ? 'en' : 'mm';

  const t = (mm, en) => L(lang, mm, en);

  const embed = new EmbedBuilder()
    .setColor(
      accepted ? '#2ECC71' : '#7C5CFF'
    )
    .setTitle(
      t(
        '✦ KEO • ကစားခွင့် အတည်ပြုရန်',
        '✦ KEO • Player Authorization'
      )
    )
    .setDescription([
      t(
        'Keo မှ ကြိုဆိုပါတယ်! မကစားမီ အောက်ပါ စည်းမျဉ်းများကို ဖတ်ရှုပေးပါ။',
        'Welcome to Keo! Read and accept these rules before playing.'
      ),

      '',

      t(
        '**📜 စည်းမျဉ်းများ**',
        '**📜 Game Rules**'
      ),

      // Old Rule 1 removed.
      t(
        '**1.** အကောင့်အများအပြားဖြင့် စတင်ဆု ထပ်မံရယူခြင်း မပြုရ။',
        '**1.** No alternate-account starter reward farming.'
      ),

      t(
        '**2.** Spam၊ လိမ်လည်ခြင်းနှင့် အခြားသူများကို နှောင့်ယှက်ခြင်း မပြုရ။',
        '**2.** No spam, scams or harassment.'
      ),

      t(
        '**3.** Discord နှင့် Server စည်းမျဉ်းများကို လိုက်နာပြီး ပြဿနာများကို Admin ထံ သတင်းပို့ပါ။',
        '**3.** Follow Discord and server rules. Report issues to an admin.'
      ),

      '',

      accepted
        ? t(
            '✅ စည်းမျဉ်းလက်ခံပြီးပါပြီ။',
            '✅ Authorized.'
          )
        : bonus
          ? t(
              '🎁 စတင်ကစားသူဆု: **50,000 coins** (တစ်ကြိမ်သာ)',
              '🎁 New Player Starter Reward: **50,000 coins** (once)'
            )
          : t(
              '🔐 ကစားသမားဟောင်း: မူလလက်ကျန်ငွေ မပြောင်းပါ။',
              '🔐 Existing player: Your balance is preserved.'
            ),

      '',

      accepted
        ? t(
            'Command များအတွက် `khelp` ရိုက်ပါ။',
            'Use `khelp` to see commands.'
          )
        : t(
            'စည်းမျဉ်းများကို ဖတ်ပြီး သဘောတူပါက လက်ခံမည်ကို နှိပ်ပါ။',
            'By accepting, you confirm that you have read and agree to the rules.'
          ),

    ].join('\n'))
    .setFooter({
      text: `KEO • Rules v${RULES_VERSION} • ${
        accepted
          ? t('အတည်ပြုပြီး', 'Authorized')
          : '2 / 2'
      }`,
    });

  const components = accepted
    ? []
    : [
        new ActionRowBuilder().addComponents(
          button(
            userId,
            `accept-${lang}`,
            t('လက်ခံမည်', 'I agree'),
            ButtonStyle.Success
          ),

          button(
            userId,
            `decline-${lang}`,
            t('မလက်ခံပါ', 'Decline'),
            ButtonStyle.Secondary
          ),

          button(
            userId,
            'language',
            t('ဘာသာစကား', 'Language'),
            ButtonStyle.Secondary
          )
        ),
      ];

  return {
    embeds: [embed],
    components,
    allowedMentions: NO_MENTIONS,
  };
}

// ======================================
// SEND RULES
// ======================================

function sendRules(message, user) {
  if (isAuthorized(user)) {
    return message.reply(
      rulesPayload(
        user,
        message.author.id
      )
    );
  }

  // All players can click the shared language menu.
  // Their next rules screen will be private.
  return message.reply(
    publicLanguagePayload()
  );
}

// ======================================
// ACCEPT RULES
// ATOMIC STARTER REWARD
// ======================================

async function acceptRules(userId, lang) {
  const eligible =
    pendingFilter(userId);

  const now = new Date();

  const setAccepted = {
    rulesAcceptedVersion: RULES_VERSION,
    rulesAcceptedAt: now,
  };

  if (lang === 'en' || lang === 'mm') {
    setAccepted.lang = lang;
  }

  // New player: grant exactly once.
  const granted = await User.updateOne(
    {
      ...eligible,

      starterGrantPending: true,

      starterGrantClaimedAt: null,

      balance: {
        $gte: 0,
        $lte:
          Number.MAX_SAFE_INTEGER -
          STARTER_COINS,
      },
    },
    {
      $inc: {
        balance: STARTER_COINS,
      },

      $set: {
        ...setAccepted,
        starterGrantPending: false,
        starterGrantClaimedAt: now,
      },
    }
  );

  if (granted.matchedCount === 1) {
    return 'granted';
  }

  // Existing player: accept rules without changing balance.
  const accepted = await User.updateOne(
    {
      ...eligible,
      starterGrantPending: {
        $ne: true,
      },
    },
    {
      $set: setAccepted,
    }
  );

  if (accepted.matchedCount === 1) {
    return 'accepted';
  }

  const current = await User.findOne({
    userId,
  })
    .select(
      'rulesAcceptedVersion isBanned'
    )
    .lean();

  if (
    !current ||
    (
      current.isBanned &&
      !isOwner(userId)
    )
  ) {
    return 'unavailable';
  }

  return isAuthorized(current)
    ? 'already'
    : 'unavailable';
}

// ======================================
// BUTTON INTERACTION HANDLER
// ======================================

async function handleRulesInteraction(i) {
  if (
    !i.isButton() ||
    !i.customId.startsWith(PREFIX)
  ) {
    return;
  }

  const payload =
    i.customId.slice(PREFIX.length);

  const [
    version,
    ownerId,
    ...actionParts
  ] = payload.split(':');

  const action =
    actionParts.join(':');

  const reply = content =>
    i.reply({
      content,
      flags: EPHEMERAL,
      allowedMentions: NO_MENTIONS,
    });

  // Check rules version.
  if (
    version !== String(RULES_VERSION)
  ) {
    return reply(
      '🔄 Rules were updated. Use `kauth` again.'
    );
  }

  // ====================================
  // PUBLIC LANGUAGE BUTTON
  // ANY PLAYER CAN CLICK
  // ====================================

  if (ownerId === 'public') {
    if (
      !['lang-mm', 'lang-en'].includes(action)
    ) {
      return reply(
        '🔄 Please use `kauth` again.'
      );
    }

    await i.deferReply({
      flags: EPHEMERAL,
    });

    try {
      const userId = i.user.id;

      // Load the account of the actual button clicker.
      const current = await getUser(
        userId,
        i.user.username
      );

      if (
        current.isBanned &&
        !isOwner(userId)
      ) {
        return i.editReply({
          content: L(
            current,
            '🚫 သင်သည် Keo Bot အသုံးပြုခွင့် ပိတ်ပင်ခံထားရပါသည်။',
            '🚫 You are banned from using Keo Bot.'
          ),
          allowedMentions: NO_MENTIONS,
        });
      }

      const lang =
        action === 'lang-en'
          ? 'en'
          : 'mm';

      // Save the selected language to this player's account.
      current.lang = lang;

      await current.save();

      setLangCache(
        userId,
        lang
      );

      // Show this player their own private rules.
      return await i.editReply(
        rulesPayload(
          current,
          userId
        )
      );

    } catch (err) {
      console.error(
        '[Authorization] public language selection error:',
        err
      );

      return i.editReply({
        content:
          '⚠️ Language selection failed. Use `kauth` again.',
        allowedMentions: NO_MENTIONS,
      });
    }
  }

  // ====================================
  // PRIVATE BUTTON OWNER SECURITY
  // ====================================

  if (
    !ownerId ||
    ownerId !== String(i.user.id)
  ) {
    console.error(
      '[Authorization] OWNER MISMATCH:',
      {
        buttonOwner: ownerId,
        clickedUser: i.user.id,
        username: i.user.username,
        customId: i.customId,
      }
    );

    return reply(
      '🔒 This authorization is not yours. Use `kauth`.'
    );
  }

  // ====================================
  // PRIVATE LANGUAGE SELECTION
  // ====================================

  if (
    ['lang-mm', 'lang-en', 'language'].includes(action)
  ) {
    await i.deferUpdate();

    try {
      const lang =
        action === 'language'
          ? null
          : action.slice(5);

      const current = lang
        ? await User.findOneAndUpdate(
            pendingFilter(ownerId),
            {
              $set: {
                lang,
              },
            },
            {
              returnDocument: 'after',
            }
          ).lean()
        : await User.findOne(
            pendingFilter(ownerId)
          ).lean();

      if (!current) {
        return i.followUp({
          content:
            '🔄 Use `kauth` to refresh your authorization status.',
          flags: EPHEMERAL,
          allowedMentions: NO_MENTIONS,
        });
      }

      if (lang) {
        setLangCache(
          ownerId,
          current.lang
        );
      }

      return await i.editReply(
        lang
          ? rulesPayload(
              current,
              ownerId
            )
          : languagePayload(
              current,
              ownerId
            )
      );

    } catch (err) {
      console.error(
        '[Authorization] language selection error:',
        err
      );

      return i.followUp({
        content:
          '⚠️ Language selection failed. Use `kauth` again.',
        flags: EPHEMERAL,
        allowedMentions: NO_MENTIONS,
      });
    }
  }

  // ====================================
  // ACCEPT / DECLINE
  // ====================================

  const match =
    /^(accept|decline)-(mm|en)$/.exec(
      action || ''
    );

  if (!match) {
    return reply(
      '🔄 Please open `kauth` again to choose your language.'
    );
  }

  const [
    ,
    choice,
    lang,
  ] = match;

  const t = (mm, en) =>
    L(lang, mm, en);

  if (choice === 'decline') {
    return reply(
      t(
        '🚫 စည်းမျဉ်းလက်ခံမှ ကစားနိုင်ပါမည်။ `kauth` ဖြင့် ပြန်လုပ်နိုင်ပါသည်။',
        '🚫 You must accept the rules before playing. Use `kauth` later.'
      )
    );
  }

  await i.deferReply({
    flags: EPHEMERAL,
  });

  let result;

  try {
    result = await acceptRules(
      ownerId,
      lang
    );

  } catch (err) {
    console.error(
      '[Authorization] acceptance error:',
      err
    );

    return i.editReply({
      content: t(
        '⚠️ အတည်ပြုချက် မသေချာပါ။ `kauth` ဖြင့် ပြန်စစ်ပါ။',
        '⚠️ Authorization not confirmed. Check `kauth` before retrying.'
      ),
      allowedMentions: NO_MENTIONS,
    });
  }

  if (
    result === 'granted' ||
    result === 'accepted'
  ) {
    setLangCache(
      ownerId,
      lang
    );
  }

  const messages = {
    granted: t(
      '✅ ကစားခွင့်ရရှိပါပြီ! 🎁 စတင်ဆု **+50,000 coins** ရရှိပါပြီ။ `khelp` သို့မဟုတ် `kcash`',
      '✅ Authorized! 🎁 You received **+50,000 coins**. Use `khelp` or `kcash`.'
    ),

    accepted: t(
      '✅ ကစားခွင့်ရရှိပါပြီ! မူလ Coins လက်ကျန် မပြောင်းပါ။ `khelp`',
      '✅ Authorized! Existing balance unchanged. Use `khelp`.'
    ),

    already: t(
      '✅ စည်းမျဉ်း လက်ခံပြီးသားပါ။ စတင်ဆု ထပ်မရပါ။ `khelp`',
      '✅ Already authorized. The starter reward cannot be claimed again. Use `khelp`.'
    ),

    unavailable: t(
      '⚠️ အတည်ပြု၍ မရပါ။ `kauth` သို့မဟုတ် Admin ထံ ဆက်သွယ်ပါ။',
      '⚠️ Authorization unavailable. Use `kauth` or contact an admin.'
    ),
  };

  await i.editReply({
    content: messages[result],
    allowedMentions: NO_MENTIONS,
  });

  // Update only the private rules message.
  // Do not change any other player's message.
  if (result !== 'unavailable') {
    const done = new EmbedBuilder()
      .setColor('#2ECC71')
      .setTitle(
        t(
          '✅ ကစားခွင့် ရရှိပါပြီ',
          '✅ Authorized'
        )
      )
      .setDescription(
        messages[result]
      );

    await i.message.edit({
      embeds: [done],
      components: [],
      allowedMentions: NO_MENTIONS,
    }).catch(err => {
      console.error(
        '[Authorization] completed message edit error:',
        err
      );
    });
  }
}

// ======================================
// EXPORTS
// ======================================

module.exports = {
  RULES_VERSION,
  STARTER_COINS,
  AUTH_COMMANDS,
  isAuthorized,
  authorizationRequired,
  languagePayload,
  rulesPayload,
  sendRules,
  acceptRules,
  handleRulesInteraction,
};
