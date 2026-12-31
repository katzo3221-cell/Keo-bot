require('dotenv').config();

const fs = require('fs');
const path = require('path');
const http = require('http');
const mongoose = require('mongoose');

const {
  Client,
  GatewayIntentBits,
  Partials,
} = require('discord.js');

const { traceStartup } = require('./utils/startupTrace');
const { commandTelemetry } = require('./utils/zoo/telemetry');
const { memoryPressure } = require('./utils/zoo/memory');
const zooCutover = require('./utils/zoo/cutover');
const { enabled: zooV2Enabled } = require('./utils/zoo/migration');
const { User, getUser, authorizationFields } = require('./models/User');
const { AUTH_COMMANDS, isAuthorized, sendRules, handleRulesInteraction } = require('./utils/authorization');
const { isOwner } = require('./utils/helpers');

const { L } = require('./utils/i18n');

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
  partials: [Partials.Message],
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

// ==========================================
// COMMAND SETTINGS
// ==========================================

const cardSessions = require('./utils/skmSessions');
cardSessions.registerDeletionHandlers(client);
const cooldowns = new Map();
const { loadChannelRouting, checkChannelRouting, createNoticeLimiter } = require('./utils/channelRouting');
const officialRouting = loadChannelRouting();
const shouldSendRouteNotice = createNoticeLimiter();
if (officialRouting?.channels) console.log('[OfficialRouting] Channels loaded:', Object.values(officialRouting.channels).flat().length);
const zooTimers = [];
let stopping = false;
let connecting;
const commandStatus = status => {
  if (commandTelemetry.hasSubscribers) commandTelemetry.publish(status);
};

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

const commandsStarted = performance.now();
loadCommandsFromDir(commandsPath);
if (zooV2Enabled()) require('./commands/zoo/v2').install(commandMap);
performance.measure('keo.command-loading', { start: commandsStarted, end: performance.now() });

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
  const ownerRecovery = commandName === 'unlockgame' && isOwner(uid);

  const reply = text =>
    message.reply(text).catch(() => {});

  if (stopping) {
    commandStatus('shutdown');
    return reply(L(uid, 'စနစ် ခဏပိတ်နေပါသည်။', 'The bot is shutting down. Please retry shortly.'));
  }

  const redirect = checkChannelRouting(officialRouting, message, commandObj, ownerRecovery);
  if (redirect) {
    if (!shouldSendRouteNotice(uid)) return;
    const rooms = redirect.unavailable ? '' : (redirect.destinations || [redirect.destination])
      .map(id => `<#${id}>`).join(' / ');
    const content = redirect.unavailable
      ? L(uid, 'Channel သတ်မှတ်ချက်တွေကို စစ်ဆေးနေပါတယ်။ Staff ကို ဆက်သွယ်ပါ။',
          'Command channels are unavailable. Please contact staff.')
      : L(uid, `ဒီ command ကို ${rooms} မှာ သုံးပါ။`,
          `Please use this command in ${rooms}.`);
    return reply({ content, allowedMentions: { parse: [], repliedUser: false } });
  }

  // ========================================
  // DATABASE CHECK
  // ========================================

  if (
    !ownerRecovery && mongoose.connection.readyState !== 1
  ) {
    commandStatus('database-unavailable');
    return reply(
      L(
        uid,
        '⚠️ Database ချိတ်ဆက်မှု ပြတ်တောက်နေပါသည်။',
        '⚠️ Database is unavailable.'
      )
    );
  }

  const zooEnabled = zooV2Enabled();
  const authorizationOnly = commandObj.authorizationOnly?.(message, args);
  const fields = zooEnabled && commandObj.playerFields;
  const projection = fields ? { ...authorizationFields, ...fields } : authorizationOnly ? authorizationFields : undefined;
  const unavailable = () => {
    commandStatus('maintenance');
    return reply(L(uid, 'Zoo ပြုပြင်ထိန်းသိမ်းနေပါသည်။', 'Zoo maintenance is in progress.'));
  };
  if (!ownerRecovery && !zooEnabled && (!await zooAllowsCommands().catch(() => false) || stopping)) return unavailable();

  // ========================================
  // ACTIVE GAME PROTECTION
  // ========================================

  if (
    !ownerRecovery && activeGambling.has(uid) &&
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

  if (!ownerRecovery && processingUsers.has(uid)) {
    commandStatus('player-busy');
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

  if (zooEnabled && !ownerRecovery) {
    const pressure = memoryPressure();
    const admissionLimit = pressure === 'normal' ? 8 : pressure === 'elevated' ? 5 : 2;
    if (processingUsers.size >= admissionLimit) {
      commandStatus('overload');
      return reply(L(uid, 'စနစ် အလုပ်များနေပါသည်။ ခဏနေမှ ထပ်စမ်းပါ။', 'The bot is busy. Please retry shortly.'));
    }
  }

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
      commandStatus('cooldown');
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

  // ========================================
  // EXECUTE COMMAND
  // ========================================

  // In-memory owner recovery is safe even while the database is unavailable
  // or the cutover is paused. Never release another command's dispatch lock.
  if (ownerRecovery) {
    const timeoutId = setTimeout(() => cooldowns.delete(cooldownKey), cooldownAmount);
    cooldowns.set(cooldownKey, { timestamp: Date.now(), spamCount: 0, timeoutId });
    try { await commandObj.execute(message, args, uid, commandName); }
    catch (err) { console.error('[CARD admin] recovery error', logMetadata(err)); await reply(L(uid, '⚠️ လုပ်ဆောင်မှု မအောင်မြင်ပါ။', '⚠️ Recovery failed.')); }
    return;
  }
  processingUsers.add(uid);

  try {
    // Read under the player lock so the account cannot predate a previous
    // command's settlement. Its transaction still checks its own writer fence.
    const commandRead = zooEnabled
      ? await zooCutover.readCommandPlayer(mongoose.connection.db, process.env.ZOO_CUTOVER_ID,
        User.collection.name, uid, projection).catch(() => null)
      : undefined;
    if (commandRead === null || stopping) return unavailable();

    const timeoutId = setTimeout(() => cooldowns.delete(cooldownKey), cooldownAmount);
    cooldowns.set(cooldownKey, { timestamp: Date.now(), spamCount: 0, timeoutId });

    const user = await getUser(
      uid,
      message.author.username,
      { projection, commandRead }
    );

    if (stopping) return unavailable();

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
    commandStatus('failed');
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

const healthServer = http.createServer((req, res) => {
  const ready =
    !stopping && client.isReady() &&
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

  const connectionStarted = performance.now();
  await mongoose.connect(
    process.env.MONGO_URI,
    {
      serverSelectionTimeoutMS: 10000,
      ...(zooV2Enabled() ? { maxPoolSize: 16, maxIdleTimeMS: 30000 } : {}),
    }
  );

  performance.measure('keo.database-connect', { start: connectionStarted, end: performance.now() });
  if (stopping) return;
  await zooCutover.assertStartup(mongoose.connection.db, zooV2Enabled(), process.env.ZOO_CUTOVER_ID);
  await User.init();
  await require('./utils/cardSettlement').initCardSettlements(User.db.db);
  const LuckEvent = require('./models/LuckEvent');
  await LuckEvent.init();
  await LuckEvent.removeLegacyExpiryIndex();
  console.log('✅ MongoDB connected');

  if (zooV2Enabled()) {
    const { initZoo, startRecovery, startRankedWorker, startFinalWorkers } = require('./utils/zoo/startup');
    await traceStartup('zoo.init', () => initZoo());
    if (stopping) return;
    zooTimers.push(startRecovery(), startRankedWorker(), startFinalWorkers());
  }

  if (stopping) return;
  await traceStartup('discord.login', () => client.login(process.env.DISCORD_TOKEN));
}

connecting = start().catch(err => {
  if (stopping) return;
  console.error(
    'Bot Startup Failed:',
    logMetadata(err)
  );

  process.exit(1);
});
async function shutdown() {
  if (stopping) return;
  stopping = true;
  cardSessions.cancelPlaying('shutdown');
  healthServer.close();
  for (const timer of zooTimers) clearInterval(timer);
  for (const entry of cooldowns.values()) clearTimeout(entry.timeoutId);
  cooldowns.clear();
  await connecting;
  const deadline = performance.now() + 15000;
  const { setTimeout: wait } = require('node:timers/promises');
  const { hasPendingSettlement } = require('./utils/cardSettlement');
  let extended = false;
  // The general dispatch deadline is soft for claimed card settlements.
  // Closing the driver while commit/reconciliation is pending can turn a
  // recoverable uncertainty into a lost outcome. Keep session locks and the
  // connection until the actual settlement path reaches a terminal result.
  while (cardSessions.hasClaimedSettlement() || hasPendingSettlement() ||
      (processingUsers.size && performance.now() < deadline)) {
    if (!extended && performance.now() >= deadline) {
      extended = true;
      console.warn('[Shutdown] Waiting for claimed card settlement beyond dispatch deadline');
    }
    await wait(25);
  }
  if (processingUsers.size) process.exitCode = 1;
  await client.destroy();
  await mongoose.disconnect();
}

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => void shutdown().catch(error => {
    console.error('Bot shutdown failed', logMetadata(error));
    process.exitCode = 1;
  }));
}

