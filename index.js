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

const { User, getUser } = require('./models/User');
const { AUTH_COMMANDS, isAuthorized, sendRules, handleRulesInteraction } = require('./utils/authorization');
const { isOwner } = require('./utils/helpers');
const { bridge: drain } = require('./utils/legacyDrain');
drain.arm();
const { createWriterGuard } = require('./utils/legacyWriterGuard');
let guardClient, writerGuard, startupComplete = false, stopping = false;
let closePromise;
async function persistClosure() {
  drain.close();
  if (!startupComplete || !writerGuard) throw Error('legacy-startup-not-complete');
  closePromise ??= writerGuard.close();
  await closePromise;
}
let persistentRoundsVerified = false;
async function drainWitness() {
  try { await persistClosure(); } catch { drain.uncertain(); return {...drain.status(),readyForStop:false,reason:'durable-close-failed'}; }
  const result = await drain.drain({timeoutMs: 180000});
  persistentRoundsVerified = false;
  if (!result.safe) return {...result, readyForStop:false};
  try {
    const pendingMines = await User.countDocuments({'minesRound.id': {$exists:true}});
    persistentRoundsVerified = pendingMines === 0 && drain.status().safe;
    return {...drain.status(), pendingMines, readyForStop:persistentRoundsVerified};
  } catch {
    drain.uncertain();
    return {...drain.status(), readyForStop:false, reason:'persisted-round-census-failed'};
  }
}

const {
  L,
  setLangCache,
} = require('./utils/i18n');

const {
  activeGambling,
  processingUsers,
} = require('./utils/gamblingState');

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

require('./utils/skmSessions').registerDeletionHandlers(client);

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

// ==========================================
// CLIENT READY
// ==========================================

client.once('clientReady', () => {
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

  // Owner-only control; closure is majority-persisted before a stop witness.
  if (commandName === 'maintenance') {
    if (!isOwner(message.author.id)) return;
    const action = args[0]?.toLowerCase();
    if (action === 'drain') {
      drain.close();
      const result = await drainWitness();
      console.info('[LegacyDrain] witness', JSON.stringify(result));
      return message.reply('Legacy drain: '+JSON.stringify(result)).catch(()=>{});
    }
    if (action === 'status') { const s=drain.status(); return message.reply('Legacy drain: '+JSON.stringify({...s,readyForStop:s.safe&&persistentRoundsVerified})).catch(()=>{}); }
    return message.reply('Use kmaintenance drain or kmaintenance status.').catch(()=>{});
  }

  const commandObj = commandMap.get(commandName);
  if (!commandObj) return;
  if (!startupComplete || stopping) return message.reply('Maintenance: writer unavailable.').catch(()=>{});
  return drain.run('command', async () => {

  const uid = message.author.id;

  const reply = text =>
    message.reply(text).catch(() => {});

  // ========================================
  // DATABASE CHECK
  // ========================================

  const ownerRecovery = commandName === 'unlockgame' && isOwner(uid);

  if (
    !ownerRecovery && mongoose.connection.readyState !== 1
  ) {
    return reply(
      L(
        uid,
        '⚠️ Database ချိတ်ဆက်မှု ပြတ်တောက်နေပါသည်။',
        '⚠️ Database is unavailable.'
      )
    );
  }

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

  // Recovery is in-memory only; do not acquire or release another command's dispatch lock.
  if (ownerRecovery) {
    try { await commandObj.execute(message, args, uid, commandName); }
    catch (err) { drain.uncertain(); console.error('[SKM admin] recovery error:', err?.code || err?.name); await reply(L(uid, '⚠️ လုပ်ဆောင်မှု မအောင်မြင်ပါ။', '⚠️ Recovery failed.')); }
    return;
  }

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
      return await sendRules(message, user);
    }

    // Database ဖတ်နေစဉ် Game Lock
    // အသစ်ရရှိခဲ့ခြင်း ရှိမရှိ ပြန်စစ်ခြင်း

    if (
      !ownerRecovery && activeGambling.has(uid) &&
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
    drain.uncertain();
    console.error(
      `Command Error (${commandName}):`,
      err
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
  }, () => message.reply('Maintenance in progress; new commands are closed.').catch(()=>{}));
});

// ==========================================
// ERROR HANDLING
// ==========================================

client.on('interactionCreate', interaction => {
  if (!interaction.isButton() || !interaction.customId.startsWith('keo_rules:')) return;
  if (!startupComplete || stopping) return interaction.reply({content:'Maintenance in progress.',flags:64}).catch(()=>{});
  Promise.resolve(drain.run('interaction', () => handleRulesInteraction(interaction),
    () => interaction.reply({content:'Maintenance in progress.',flags:64}).catch(()=>{})))
    .catch(err => console.error('[Authorization] interaction error:', err));
});

client.on('error', err => {
  console.error(
    'Discord Client Error:',
    err
  );
});

process.on(
  'unhandledRejection',
  err => {
    drain.uncertain();
    console.error(
      'Unhandled Rejection:',
      err
    );
  }
);

// ==========================================
// HEALTH CHECK
// ==========================================

const healthServer = http.createServer((req, res) => {
  const ready =
    startupComplete && !stopping && client.isReady() &&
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

  // No application database initialization or Discord login before the
  // exclusive one-use ticket is claimed on the URI's selected database.
  if (!process.env.LEGACY_WRITER_TICKET) throw Error('legacy-ticket-required');
  guardClient = await new mongoose.mongo.MongoClient(process.env.MONGO_URI,{
    serverSelectionTimeoutMS:10000
  }).connect();
  writerGuard = createWriterGuard(guardClient.db());
  await writerGuard.claim(process.env.LEGACY_WRITER_TICKET);
  if (stopping) throw Error('legacy-startup-interrupted');
  await mongoose.connect(
    process.env.MONGO_URI,
    {
      serverSelectionTimeoutMS: 10000,
      monitorCommands: true,
    }
  );

  drain.monitor(mongoose.connection.getClient());
  await User.init();
  const LuckEvent = require('./models/LuckEvent');
  await LuckEvent.init();
  await LuckEvent.removeLegacyExpiryIndex();
  console.log('✅ MongoDB connected');

  await writerGuard.checkRunning();
  if (stopping) throw Error('legacy-startup-interrupted');
  await client.login(process.env.DISCORD_TOKEN);
  if (stopping) throw Error('legacy-startup-interrupted');
  startupComplete = true;
}

const connecting = drain.run('background', start);
connecting.catch(async err => {
  // Do not release a claimed ticket on startup failure: outcomes may be unknown.
  drain.close();
  console.error('Bot Startup Failed:', err?.name);
  try { await client.destroy(); await mongoose.disconnect(); await guardClient?.close(); } finally {
    process.exit(1);
  }
});
async function shutdown() {
  if (stopping) return;
  stopping = true;
  drain.close();
  // An interrupted startup cannot provide a trustworthy clean-stop witness.
  if (!startupComplete) { process.exitCode=1; return; }
  // Do not cancel existing collectors: some legacy games settle on end.
  // SIGTERM is a fallback; the owner must first obtain an explicit drain witness.
  const result = await drainWitness();
  console.info('[LegacyDrain] shutdown witness', JSON.stringify(result));
  if (!result.readyForStop) {
    process.exitCode = 1;
    return; // no false success or forced disconnect with uncertain operations
  }
  for (const entry of cooldowns.values()) clearTimeout(entry.timeoutId);
  cooldowns.clear();
  healthServer.close();
  await client.destroy();
  await mongoose.disconnect();
  // Seal only after application database and Discord gateway are disconnected.
  // A crash or uncertain seal leaves the ticket unusable for automatic restart.
  await writerGuard.seal();
  await guardClient.close();
  console.info('[LegacyDrain] disconnected and ticket sealed');
}
for (const sig of ['SIGTERM','SIGINT']) {
  process.once(sig,()=>void shutdown().catch(()=>{
    drain.uncertain();
    console.error('[LegacyDrain] shutdown failed');
    process.exitCode=1;
  }));
}
