'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadChannelRouting, checkChannelRouting, createNoticeLimiter } = require('../utils/channelRouting');

const guildId = '111111111111111111';
const names = ['hunting', 'collection', 'battle', 'marketplace', 'blackjack', 'slots', 'quiz', 'commands'];
const channels = Object.fromEntries(names.map((key,i) => [key, String(200000000000000000n + BigInt(i))]));
const env = {
  KEO_OFFICIAL_ROUTING_ENABLED: '1',
  KEO_OFFICIAL_GUILD_ID: guildId,
  KEO_OFFICIAL_CHANNELS_JSON: JSON.stringify(channels),
};
const config = loadChannelRouting(env);
const check = (cmd, id, cfg = config, guild = guildId) =>
  checkChannelRouting(cfg, { guildId: guild, channelId: id }, { names: [cmd] }, false);

for (const [group, aliases] of Object.entries({
  hunting: 'h hunt', collection: 'z zoo zooid col collection dex pokedex',
  battle: 'battle b team select', marketplace: 'sell sellall', blackjack: 'bj blackjack',
  slots: 's slots', quiz: 'quiz', commands: 'skm shan help auth top lb unlockgame daily',
})) {
  test('correct destination and wrong-channel rejection for ' + group, () => {
    for (const name of aliases.split(' ')) {
      assert.equal(check(name, channels[group]), null);
      assert.deepEqual(check(name, 'other'), { destination: channels[group] });
    }
  });
}

test('new aliases follow their registered command', () => {
  assert.equal(checkChannelRouting(config, { guildId, channelId: channels.blackjack },
    { names: ['newAlias', 'BJ'] }, false), null);
});
test('foreign guild, DM, disabled flag and verified owner recovery pass', () => {
  assert.equal(check('h', 'other', config, '999999999999999999'), null);
  assert.equal(check('h', 'other', config, null), null);
  assert.equal(loadChannelRouting({}), null);
  assert.equal(checkChannelRouting(config, { guildId }, { names: ['unlockgame'] }, true), null);
});
test('allow policy leaves only unmapped commands unrestricted', () => {
  const cfg = loadChannelRouting({ ...env, KEO_OFFICIAL_DEFAULT_COMMAND_POLICY: 'allow' });
  assert.equal(check('help', 'other', cfg), null);
  assert.equal(check('h', 'other', cfg).destination, channels.hunting);
});
test('malformed settings never block other guilds or leak config into logs', () => {
  const warnings = [];
  const log = { warn: x => warnings.push(x) };
  assert.equal(loadChannelRouting({ ...env, KEO_OFFICIAL_GUILD_ID: 'broken' }, log), null);
  for (const value of ['{bad', '{}', 'null', '[]', JSON.stringify({ ...channels, slots: channels.quiz }),
    JSON.stringify({ ...channels, quiz: guildId }), JSON.stringify({ ...channels, commands: 123 }),
    JSON.stringify({ ...channels, extra: guildId }), JSON.stringify({ ...channels, quiz: '99999999999999999999' })]) {
    const cfg = loadChannelRouting({ ...env, KEO_OFFICIAL_CHANNELS_JSON: value }, log);
    assert.deepEqual(check('h', 'other', cfg), { unavailable: true });
    assert.equal(check('h', 'other', cfg, 'different'), null);
  }
  assert.ok(warnings.length && warnings.every(x => !x.includes(guildId)));
});
test('notices are limited independently from game cooldowns', () => {
  const allow = createNoticeLimiter();
  assert.ok(allow('one', 1000));
  assert.ok(!allow('one', 1001));
  assert.ok(allow('two', 1001));
  assert.ok(allow('one', 6000));
});

// Run the actual entrypoint with in-memory Discord, filesystem and database adapters.
function dispatcher() {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const handlers = {};
  const counts = { db: 0, users: 0, reads: 0, locks: 0, timers: 0, executed: 0 };
  const calls = [];
  const processingUsers = new Set();
  const modules = {
    dotenv: { config() {} },
    './utils/startupTrace': require('../utils/startupTrace'),
    './utils/zoo/telemetry': { commandTelemetry: {} },
    './utils/zoo/memory': { memoryPressure: () => 'normal' },
    './utils/zoo/migration': { enabled: () => true },
    './commands/zoo/v2': { install(map) { assert.ok(map.has('h')); } },
    './utils/zoo/cutover': { readCommandPlayer: async () => { counts.reads++; return {}; } },
    fs: { readdirSync: () => [{ name: 'fixture.js', isDirectory: () => false, isFile: () => true }] },
    path,
    http: { createServer: () => ({ listen() {} }) },
    mongoose: { connection: { get readyState() { counts.db++; return 1; } } },
    'discord.js': {
      Client: class { once() {} on(event, handler) { handlers[event] = handler; } },
      GatewayIntentBits: {}, Partials: {},
    },
    './models/User': { User: { collection: { name: 'users' } }, getUser: async () => { counts.users++; return { lang: 'en' }; } },
    './utils/authorization': { isAuthorized: () => true },
    './utils/helpers': { isOwner: id => id === 'owner' },
    './utils/i18n': { L: (_id, _mm, en) => en, setLangCache() {} },
    './utils/gamblingState': { activeGambling: new Set(), processingUsers },
    './utils/skmSessions': { registerDeletionHandlers() {} },
    './utils/channelRouting': { checkChannelRouting, createNoticeLimiter, loadChannelRouting: () => loadChannelRouting(env) },
    '/app/commands/fixture.js': [['hunt', 'h'], ['s', 'slots'], ['unlockgame'], ['help']].map(names =>
      ({ names, execute: async () => { counts.executed++; } })),
  };
  processingUsers.add = function (id) { counts.locks++; return Set.prototype.add.call(this, id); };
  // Do not run start() here. Only the message handler is under test.
  const src = fs.readFileSync(path.join(__dirname, '../index.js'), 'utf8');
  const start = src.lastIndexOf('\nconnecting = start().catch(');
  assert.ok(start > 0);
  vm.runInNewContext(src.slice(0, start), {
    __dirname: '/app', require: id => { assert.ok(Object.hasOwn(modules, id), id); return modules[id]; },
    performance, process: { env, on() {} }, setTimeout: () => ++counts.timers, clearTimeout() {}, console,
  });
  return {
    counts, calls,
    send: (content, channelId, id = 'user', extra = {}) => handlers.messageCreate({
      guildId, channelId, content, author: { id }, reply: async x => calls.push(x), ...extra,
    }),
  };
}
test('wrong channel stops before all game state, and immediate correct retry executes', async () => {
  const d = dispatcher();
  await d.send(' K H  ', channels.slots);
  await d.send('khunt', channels.slots);
  assert.deepEqual(d.counts, { db: 0, users: 0, reads: 0, locks: 0, timers: 0, executed: 0 });
  assert.equal(d.calls.length, 1);
  assert.ok(d.calls[0].content.includes('<#' + channels.hunting + '>'));
  assert.equal(d.calls[0].allowedMentions.repliedUser, false);
  await d.send('kh', channels.hunting);
  assert.deepEqual(d.counts, { db: 1, users: 1, reads: 1, locks: 1, timers: 1, executed: 1 });
});
test('failed notice, unknown command and unrelated chat never execute', async () => {
  const d = dispatcher();
  await d.send('ks 100', channels.hunting, 'player', { reply: async () => { throw Error('No permission'); } });
  await d.send('ksm', channels.slots);
  await d.send('hello', channels.hunting);
  assert.equal(d.counts.db, 0);
  assert.equal(d.counts.executed, 0);
  assert.equal(d.calls.length, 0);
});
test('only authenticated owner recovery bypasses routing', async () => {
  const d = dispatcher();
  await d.send('kunlockgame', channels.quiz);
  assert.equal(d.counts.executed, 0);
  await d.send('kunlockgame', channels.quiz, 'owner');
  assert.equal(d.counts.executed, 1);
  assert.equal(d.counts.db, 0);
  await d.send('kh', channels.quiz, 'owner');
  assert.equal(d.counts.executed, 1);
});


test('every route accepts three exact IDs, never another group or thread', () => {
  const triples = Object.fromEntries(names.map((key,i) => [key, [channels[key],
    String(300000000000000000n+BigInt(i)), String(400000000000000000n+BigInt(i))]]));
  const routes = loadChannelRouting({...env, KEO_OFFICIAL_CHANNELS_JSON: JSON.stringify(triples)});
  ['h','z','team','sell','bj','slots','quiz','help'].forEach((alias,i) => {
    const ids = triples[names[i]];
    for (const id of [...Object.values(triples).flat(),'thread']) {
      const result = check(alias,id,routes);
      if (ids.includes(id)) assert.equal(result,null);
      else assert.deepEqual(result,{destination:ids[0],destinations:ids});
    }
  });
});
test('malformed channel lists are rejected', () => {
  for (const hunting of [[],[channels.quiz],[channels.hunting,channels.hunting],
    [guildId],[[channels.hunting]],['bad'],['1','2','3','4'].map(n=>n+'00000000000000000')]) {
    assert.equal(loadChannelRouting({...env,KEO_OFFICIAL_CHANNELS_JSON: JSON.stringify({...channels,hunting})},{warn(){}}).channels,null);
  }
});
test('optional expansion keeps original destinations for rollback', () => {
  const second = '900000000000000001';
  const load = hunting => loadChannelRouting({...env, KEO_OFFICIAL_ROOMS_JSON:JSON.stringify({...channels,hunting})},{warn(){}});
  assert.equal(check('h',second,load([channels.hunting,second])),null);
  assert.equal(check('h',second,load([second,channels.hunting])).destination,channels.hunting);
  assert.equal(check('h',second,load([channels.hunting,channels.quiz])).destination,channels.hunting);
  assert.equal(check('h',second).destination,channels.hunting);
});
test('SKM rooms are optional and separate from slots, commands and blackjack', () => {
  const rooms=['500000000000000001','500000000000000002','500000000000000003'];
  const cfg = value => loadChannelRouting({...env, KEO_OFFICIAL_SKM_JSON:JSON.stringify(value)},{warn(){}});
  for (const alias of ['skm','shan']) {
    for (const id of rooms) assert.equal(check(alias,id,cfg(rooms)),null);
    for (const id of Object.values(channels)) assert.deepEqual(check(alias,id,cfg(rooms)).destinations,rooms);
    assert.equal(check(alias,rooms[0],cfg(rooms),'999999999999999999'),null);
    for(const bad of [[...rooms,rooms[0]],[rooms[0],rooms[1],channels.slots],[rooms[0],rooms[1],rooms[1]]])
      assert.equal(check(alias,channels.commands,cfg(bad)),null);
  }
  assert.equal(check('s',rooms[0],cfg(rooms)).destination,channels.slots);
  assert.equal(check('bj',rooms[0],cfg(rooms)).destination,channels.blackjack);
});
