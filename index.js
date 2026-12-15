require('dotenv').config();

const fs = require('fs');
const path = require('path');
const http = require('http');
const mongoose = require('mongoose');

const {
  Client,
  GatewayIntentBits,
} = require('discord.js');

const zooCutover = require('./utils/zoo/cutover');
const { enabled: zooV2Enabled } = require('./utils/zoo/migration');
const { User, getUser } = require('./models/User');
const { AUTH_COMMANDS, isAuthorized, sendRules, handleRulesInteraction } = require('./utils/authorization');
const { isOwner } = require('./utils/helpers');

const {
  L,
  setLangCache,
} = require('./utils/i18n');

const {
  activeGambling,
  processingUsers,
} = require('./utils/gamblingState');

function logMetadata(error) {
  const { code } = error ?? {};
  return {
    name: error instanceof Error ? error.constructor.name : typeof error,
    code: typeof code === 'number' || /^[a-z][a-z0-9-]{1,47}$/.test(String(code)) ? code : undefined,
  };
}

async function zooAllowsCommands() {
  const db = mongoose.connection.db;
  if (zooV2Enabled()) {
    await zooCutover.assertStartup(db, true, process.env.ZOO_CUTOVER_ID);
    return true;
  }
  // A process started before preparation must stop taking new commands too.
  return !await zooCutover.control(db);
}

// ==========================================
// DISCORD CLIENT
// ==========================================

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

// ==========================================
// COMMAND SETTINGS
// ==========================================

const cooldowns = new Map();

const DURING_GAME = new Set([
  'cash',
  'bal',
  'help', 'command', 'commands', 'cmd',
  'botstats',
  'stats',
]);

const FAST_COMMANDS = new Set([
  'cash', 'bal',
  'zoo', 'z', 'zooid',
  'inv', 'inventory', 'bag',
  'profile', 'p', 'lvl', 'level',
  'cd', 'cooldown', 'cooldowns', 'luck',
  'limits', 'quest', 'quests', 'q',
  'col', 'collection',
  'shop', 'top', 'lb',
  'help', 'command', 'commands', 'cmd', 'avater', 'avatar',
  'av', 'pfp', 'team', 'select',
  'botstats', 'stats',
  'lang', 'language',
]);

const commandMap = new Map();

const commandsPath = path.join(
  __dirname,
  'commands'
);

// ==========================================
// LOAD COMMANDS
// ==========================================

function loadCommandsFromDir(dirPath) {
  const entries = fs.readdirSync(
    dirPath,
    { withFileTypes: true }
  );

  for (const entry of entries) {
    const fullPath = path.join(
      dirPath,
      entry.name
    );

    if (entry.isDirectory()) {
      loadCommandsFromDir(fullPath);
      continue;
    }

    if (
      !entry.isFile() ||
      !entry.name.endsWith('.js')
    ) {
      continue;
    }

    let commands;
    try { commands = require(fullPath); } catch (err) {
      console.error(`[Startup] Failed loading ${fullPath}`, err);
      throw err;
    }

    if (!Array.isArray(commands)) {
      continue;
    }

    for (const cmd of commands) {
      if (
        !cmd ||
        !Array.isArray(cmd.names)
      ) {
        continue;
      }

      for (const name of cmd.names) {
        const alias =
          name.toLowerCase();

        if (commandMap.has(alias)) {
          throw new Error(
            `Duplicate command alias: ${alias}`
          );
        }

        commandMap.set(alias, cmd);
      }
    }
  }
}

loadCommandsFromDir(commandsPath);
if (zooV2Enabled()) require('./commands/zoo/v2').install(commandMap);

// ==========================================
// CLIENT READY
// ==========================================

client.once('clientReady', () => {
  if (zooV2Enabled()) void require('./utils/zoo/discord-emoji').warmZooEmojis(client);
  console.log(
    `✅ ${client.user.tag} is online!`
  );

  console.log(
    `✅ Commands: ${commandMap.size}`
  );
});

// ==========================================
// MESSAGE HANDLER
// ==========================================

client.on('messageCreate', async message => {
  if (message.author.bot) return;

  const content = message.content.trim();

  if (
    !content.toLowerCase().startsWith('k')
  ) {
    return;
  }

  const withoutPrefix =
    content.slice(1).trim();

  if (!withoutPrefix) return;

  const args =
    withoutPrefix.split(/\s+/);

  const commandName =
    args.shift().toLowerCase();

  const commandObj =
    commandMap.get(commandName);

  if (!commandObj) return;

  const uid = message.author.id;

  const reply = text =>
    message.reply(text).catch(() => {});

  // ========================================
  // DATABASE CHECK
  // ========================================

  if (
    mongoose.connection.readyState !== 1
  ) {
    return reply(
      L(
        uid,
        '⚠️ Database ချိတ်ဆက်မှု ပြတ်တောက်နေပါသည်။',
        '⚠️ Database is unavailable.'
      )
    );
  }

  if (!await zooAllowsCommands().catch(() => false)) {
    return reply(L(uid, 'Zoo ပြုပြင်ထိန်းသိမ်းနေပါသည်။', 'Zoo maintenance is in progress.'));
  }

  // ========================================
  // ACTIVE GAME PROTECTION
  // ========================================

  if (
    activeGambling.has(uid) &&
    !DURING_GAME.has(commandName)
  ) {
    return reply(
      L(
        uid,
        '⏳ လက်ရှိပွဲ ပြီးဆုံးမှ ထပ်လုပ်ပါ။',
        '⏳ Finish your active game first.'
      )
    );
  }

  // ========================================
  // COMMAND LOCK
  // ========================================

  if (processingUsers.has(uid)) {
    return reply(
      L(
        uid,
        '⏳ အရင် Command ကို လုပ်ဆောင်နေဆဲ ဖြစ်ပါတယ်။',
        '⏳ Your previous command is still running.'
      )
    );
  }

  // ========================================
  // COOLDOWN
  // ========================================

  const nowTime = Date.now();

  const baseName =
    commandObj.names[0].toLowerCase();

  const cooldownAmount =
    typeof commandObj.cooldown === 'number'
      ? commandObj.cooldown
      : FAST_COMMANDS.has(baseName) ||
        FAST_COMMANDS.has(commandName)
        ? 3000
        : 6000;

  const cooldownKey =
    `${uid}_${baseName}`;

  const previous =
    cooldowns.get(cooldownKey);

  if (previous) {
    const expiration =
      previous.timestamp + cooldownAmount;

    if (nowTime < expiration) {
      previous.spamCount += 1;

      const remaining = (
        (expiration - nowTime) / 1000
      ).toFixed(1);

      if (previous.spamCount === 1) {
        return reply(
          L(
            uid,
            `⏳ ဖြည်းဖြည်းရိုက်ပါ။ နောက်ထပ် **${remaining} စက္ကန့်** စောင့်ပါ။`,
            `⏳ Slow down! Wait **${remaining}s**.`
          )
        );
      }

      if (previous.spamCount === 2) {
        return reply(
          L(
            uid,
            `⏳ ခဏစောင့်ပါဦး။ **${remaining}s** ကျန်ပါသေးတယ်။`,
            `⏳ Please wait **${remaining}s**.`
          )
        );
      }

      return;
    }

    clearTimeout(previous.timeoutId);
  }

  const timeoutId = setTimeout(
    () => cooldowns.delete(cooldownKey),
    cooldownAmount
  );

  cooldowns.set(cooldownKey, {
    timestamp: nowTime,
    spamCount: 0,
    timeoutId,
  });

  // ========================================
  // EXECUTE COMMAND
  // ========================================

  processingUsers.add(uid);

  try {
    const user = await getUser(
      uid,
      message.author.username
    );

    setLangCache(uid, user.lang);

    if (
      user.isBanned &&
      !isOwner(uid)
    ) {
      return await reply(
        L(
          user,
          '🚫 သင်သည် Keo Bot အသုံးပြုခွင့် ပိတ်ပင်ခံထားရပါသည်။',
          '🚫 You are banned from using Keo Bot.'
        )
      );
    }

    if (!isAuthorized(user) && !AUTH_COMMANDS.includes(commandName)) {
      return await sendRules(message);
    }

    // Database ဖတ်နေစဉ် Game Lock
    // အသစ်ရရှိခဲ့ခြင်း ရှိမရှိ ပြန်စစ်ခြင်း

    if (
      activeGambling.has(uid) &&
      !DURING_GAME.has(commandName)
    ) {
      return await reply(
        L(
          user,
          '⏳ လက်ရှိပွဲ ပြီးဆုံးမှ ထပ်လုပ်ပါ။',
          '⏳ Finish your active game first.'
        )
      );
    }

    await commandObj.execute(
      message,
      args,
      user,
      commandName
    );

  } catch (err) {
    console.error(
      `Command Error (${commandName}):`,
      logMetadata(err)
    );

    await reply(
      L(
        uid,
        '⚠️ Command လုပ်ဆောင်ရာတွင် အမှားဖြစ်ပွားသွားပါတယ်။ ခဏနေမှ ပြန်စမ်းပါ။',
        '⚠️ A temporary error occurred. Please try again later.'
      )
    );

  } finally {
    processingUsers.delete(uid);
  }
});

// ==========================================
// ERROR HANDLING
// ==========================================

client.on('interactionCreate', interaction => {
  handleRulesInteraction(interaction, { available: () => zooAllowsCommands().catch(() => false) }).catch(error => {
    // Raw Discord errors can contain webhook URLs with interaction tokens.
    console.error('[Authorization] Discord response failed', logMetadata(error));
  });
});

client.on('error', err => {
  console.error(
    'Discord Client Error:',
    logMetadata(err)
  );
});

process.on(
  'unhandledRejection',
  err => {
    console.error(
      'Unhandled Rejection:',
      logMetadata(err)
    );
  }
);

// ==========================================
// HEALTH CHECK
// ==========================================

http.createServer((req, res) => {
  const ready =
    client.isReady() &&
    mongoose.connection.readyState === 1;

  res.writeHead(
    ready ? 200 : 503,
    {
      'Content-Type': 'text/plain',
    }
  );

  res.end(
    ready
      ? 'Keo Bot is ready'
      : 'Keo Bot is not ready'
  );

}).listen(
  process.env.PORT || 8000
);

// ==========================================
// START BOT
// ==========================================

async function start() {
  if (
    !process.env.MONGO_URI ||
    !process.env.DISCORD_TOKEN
  ) {
    throw new Error(
      'Missing MONGO_URI or DISCORD_TOKEN'
    );
  }

  await mongoose.connect(
    process.env.MONGO_URI,
    {
      serverSelectionTimeoutMS: 10000,
      ...(zooV2Enabled() ? { maxPoolSize: 16, maxIdleTimeMS: 30000 } : {}),
    }
  );

  await zooCutover.assertStartup(mongoose.connection.db, zooV2Enabled(), process.env.ZOO_CUTOVER_ID);
  await User.init();
  const LuckEvent = require('./models/LuckEvent');
  await LuckEvent.init();
  await LuckEvent.removeLegacyExpiryIndex();
  console.log('✅ MongoDB connected');

  if (zooV2Enabled()) {
    const { initZoo, startRecovery, startRankedWorker, startFinalWorkers } = require('./utils/zoo/startup');
    await initZoo();
    startRecovery();
    startRankedWorker();
    startFinalWorkers();
  }

  await client.login(
    process.env.DISCORD_TOKEN
  );
}

start().catch(err => {
  console.error(
    'Bot Startup Failed:',
    logMetadata(err)
  );

  process.exit(1);
});