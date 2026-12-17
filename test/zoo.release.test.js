'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { mkdir, mkdtemp, readdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const { promisify } = require('node:util');
const { mongo: { MongoServerError } } = require('mongoose');
const { inventory, gifDimensions } = require('../scripts/staging/zoo-assets');
const { permitsGuildEvent, stageTarget, verifyBot, serveHostedHealth } = require('../scripts/staging/zoo-stage');
const { hostedTarget, hostedApproval, verifyHostedRoles, runHostedDatabase,
  hostedMongoStep, hostedMongoDiagnostic } = require('../scripts/staging/zoo-hosted-db');

test('asset inventory distinguishes 140 static and 30 animated files from 170 battle sprites', async t => {
  const root = await mkdtemp(join(tmpdir(), 'zoo-unfilled-assets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { summary, complete, records } = await inventory(root);
  assert.equal(complete, false);
  assert.deepEqual(Object.fromEntries(Object.entries(summary).map(([name, value]) =>
    [name, value.missing ?? value])), { species: 170, battlePng: 170, staticEmoji: 140,
    animatedEmoji: 30, discordMappings: 170 });
  assert.equal(records.find(entry => entry.id === 'voiddragon').emojiFile, 'emoji/voiddragon.gif');
  assert.ok(records.every(entry => entry.fallback));
});

test('the asset verifier requires a complete multi-frame GIF', () => {
  const header = Buffer.from('47494638396101000100800000000000ffffff', 'hex');
  const frame = Buffer.from('2c0000000001000100000202440100', 'hex');
  const end = Buffer.from([0x3b]);
  assert.deepEqual(gifDimensions(Buffer.concat([header, frame, frame, end])), { width: 1, height: 1 });
  assert.equal(gifDimensions(Buffer.concat([header, frame, end])), null);
  assert.equal(gifDimensions(Buffer.concat([header, frame, frame])), null);
});

test('the staging launcher builds only a dedicated loopback target and rejects other guild events', () => {
  assert.match(stageTarget('zoo_stage_live'), /127\.0\.0\.1:27217\/zoo_stage_live\?replicaSet=rsZooStage&directConnection=true$/);
  for (const target of ['keo', 'admin', 'zoo_stage_live?replicaSet=rs0', 'mongodb://example.org']) {
    assert.throws(() => stageTarget(target), /must start with zoo_stage_/);
  }
  assert.equal(permitsGuildEvent('allowed', 'messageCreate', { guildId: 'allowed' }), true);
  assert.equal(permitsGuildEvent('allowed', 'messageCreate', {}), false);
  assert.equal(permitsGuildEvent('allowed', 'interactionCreate', { guildId: 'other' }), false);
  assert.equal(permitsGuildEvent('allowed', 'clientReady'), true);
});

test('the staging Discord preflight rejects the production identity and extra guilds', async () => {
  const fixture = { ZOO_STAGE_BOT_TOKEN: 'fixture-token', ZOO_STAGE_BOT_ID: '111111111111111111',
    ZOO_PRODUCTION_BOT_ID: '222222222222222222', ZOO_STAGE_GUILD_ID: '333333333333333333',
    ZOO_STAGE_OWNER_ID: '444444444444444444', ZOO_STAGE_SECOND_TESTER_ID: '666666666666666666' };
  const fake = (userId, guildIds) => async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bot fixture-token');
    assert.equal(options.redirect, 'error');
    return { ok: true, async json() {
      return url.endsWith('/users/@me') ? { id: userId, bot: true } : guildIds.map(id => ({ id }));
    } };
  };
  await assert.rejects(verifyBot(fixture, fake(fixture.ZOO_PRODUCTION_BOT_ID, [])), /wrong bot/);
  await assert.rejects(verifyBot(fixture, fake(fixture.ZOO_STAGE_BOT_ID,
    [fixture.ZOO_STAGE_GUILD_ID, '555555555555555555'])), /only in the specified private guild/);
  assert.equal((await verifyBot(fixture, fake(fixture.ZOO_STAGE_BOT_ID, [fixture.ZOO_STAGE_GUILD_ID]))).guild,
    fixture.ZOO_STAGE_GUILD_ID);
});

const stageUri = 'mongodb+srv://zoo_stage_user:fixture@keozoostage.cd24wr2.mongodb.net/zoo_stage_live';
const configuration = { ZOO_STAGE_HOSTED_APPROVED: '1', ZOO_STAGE_DB: 'zoo_stage_live',
  ZOO_STAGE_MONGO_HOST: 'keozoostage.cd24wr2.mongodb.net', ZOO_PRODUCTION_MONGO_HOST: 'keo.jckuhe6.mongodb.net',
  ZOO_STAGE_REPLICA: 'atlas-xgd7yk-shard-0', PORT: '10000', ZOO_STAGE_MONGO_URI: stageUri };
const authInfo = { authenticatedUsers: [{ user: 'zoo_stage_user', db: 'admin' }],
  authenticatedUserRoles: [{ db: 'zoo_stage_live', role: 'readWrite' }] };

test('hosted staging pins Atlas identity and prevents TLS and replica overrides before connecting', () => {
  const target = hostedTarget(configuration);
  const uri = new URL(target.uri);
  assert.equal(target.setName, 'atlas-xgd7yk-shard-0');
  assert.equal(uri.searchParams.get('tls'), 'true');
  assert.equal(uri.searchParams.get('replicaset'), target.setName);
  assert.equal(uri.searchParams.get('authsource'), 'admin');
  const { mongo: { MongoClient } } = require('mongoose');
  const driverOptions = new MongoClient(target.uri).options;
  assert.equal(driverOptions.tls, true);
  assert.equal(driverOptions.replicaSet, target.setName);
  assert.equal(driverOptions.credentials.source, 'admin');
  assert.throws(() => hostedTarget({ ...configuration, ZOO_STAGE_HOSTED_APPROVED: '0' }), /approval gate is closed/);
  assert.throws(() => hostedTarget({ ...configuration, ZOO_STAGE_MONGO_HOST: configuration.ZOO_PRODUCTION_MONGO_HOST,
    ZOO_PRODUCTION_MONGO_HOST: 'different.example.test' }), /pinned separate Atlas host/);
  for (const bad of [stageUri.replace('keozoostage.cd24wr2', 'keo.jckuhe6'), stageUri.replace('zoo_stage_live', 'production'),
    stageUri.replace('zoo_stage_user', 'other_user'), stageUri.replace('mongodb+srv', 'mongodb'), stageUri + '?tls=false',
    stageUri + '?tls=true&TLS=true', stageUri + '?tlsAllowInvalidCertificates=true',
    stageUri + '?srvServiceName=other', stageUri + '?replicaSet=rs0', stageUri + '?authSource=zoo_stage_live']) {
    assert.throws(() => hostedTarget({ ...configuration, ZOO_STAGE_MONGO_URI: bad }), /pinned TLS SRV/);
  }
  assert.doesNotThrow(() => verifyHostedRoles({ authInfo }, 'zoo_stage_live'));
  assert.throws(() => verifyHostedRoles({ authInfo }, 'other_db'), /one readWrite role/);
  assert.throws(() => verifyHostedRoles({ authInfo: { ...authInfo, authenticatedUsers: [{ user: 'other_user', db: 'admin' }] } },
    'zoo_stage_live'), /pinned Atlas user/);
  const excessiveRoles = [...authInfo.authenticatedUserRoles, { db: 'admin', role: 'readAnyDatabase' }];
  assert.throws(() => verifyHostedRoles({ authInfo: { ...authInfo, authenticatedUserRoles: excessiveRoles } },
    'zoo_stage_live'), /one readWrite role/);
});

test('hosted initialization and activation have separate explicit approvals', () => {
  const id = '00000000-0000-4000-8000-000000000000';
  const binding = { ZOO_STAGE_CUTOVER_ID: id, ZOO_STAGE_HOSTED_ACTIVATE_GENERATION: '1' };
  assert.throws(() => hostedApproval('prepare-hosted', binding), /initialization gate is closed/);
  assert.deepEqual(hostedApproval('prepare-hosted', { ZOO_STAGE_HOSTED_INIT: '1' }), {});
  assert.throws(() => hostedApproval('start-hosted-core', {}), /recorded cutover ID/);
  assert.throws(() => hostedApproval('activate-hosted-core', { ZOO_STAGE_CUTOVER_ID: id }), /approved paused generation/);
  assert.deepEqual(hostedApproval('activate-hosted-core', binding), { id, generation: 1 });
  assert.deepEqual(hostedApproval('start-hosted-core', binding), { id });
});

test('hosted database operations cannot touch collections before replica and role checks pass', async () => {
  const target = hostedTarget(configuration);
  const fakeClient = (setName, roleResult, isWritablePrimary = true) => ({
    db(name) {
      assert.ok(name === 'admin' || name === target.database);
      return {
        async command(command) {
          if (name === 'admin') {
            assert.deepEqual(command, { hello: 1 });
            return { setName, isWritablePrimary };
          }
          assert.deepEqual(command, { connectionStatus: 1 });
          if (roleResult instanceof Error) throw roleResult;
          return roleResult;
        },
        collection() { assert.fail('collection accessed before preflight was verified'); },
        listCollections() { assert.fail('collections listed before preflight was verified'); },
      };
    },
  });
  for (const action of ['prepare-hosted', 'activate-hosted-core', 'start-hosted-core']) {
    await assert.rejects(runHostedDatabase(fakeClient('rs0', { authInfo }), target, action, {}), /pinned hosted staging/);
    await assert.rejects(runHostedDatabase(fakeClient(target.setName, { authInfo }, false), target, action, {}), /primary/);
    await assert.rejects(runHostedDatabase(fakeClient(target.setName, {}), target, action, {}), /one readWrite role/);
  }
  const rejected = new MongoServerError({ code: 8000, codeName: 'AtlasError', errmsg: 'fixture private response' });
  await assert.rejects(runHostedDatabase(fakeClient(target.setName, rejected), target, 'prepare-hosted', {}), error => {
    assert.equal(error, rejected);
    assert.deepEqual(hostedMongoDiagnostic(error), { step: 'connection-status', code: 8000, codeName: 'AtlasError' });
    return true;
  });
});

test('hosted diagnostics keep the deepest step and suppress unrecognized server text', async () => {
  const error = new MongoServerError({ code: 13, codeName: 'CredentialLikeText', errmsg: 'private message' });
  await assert.rejects(hostedMongoStep('initialize-staging-transaction', () =>
    hostedMongoStep('insert-synthetic-provenance', () => { throw error; })), failure => {
    assert.equal(failure, error);
    assert.deepEqual(hostedMongoDiagnostic(failure), { step: 'insert-synthetic-provenance', code: 13, codeName: null });
    return true;
  });
});

test('the hosted CLI logs only safe metadata for an authentication failure', async t => {
  const root = await mkdtemp(join(tmpdir(), 'zoo-hosted-diagnostic-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const preload = join(root, 'reject-connect.cjs');
  await writeFile(preload, `
    const { mongo: { MongoClient, MongoServerError } } = require(${JSON.stringify(require.resolve('mongoose'))});
    MongoClient.prototype.connect = async function () {
      const cause = new MongoServerError({ code: 18, codeName: 'AuthenticationFailed',
        errmsg: process.env.ZOO_STAGE_MONGO_URI, detail: 'private fixture field' });
      throw new Error('private wrapper message', { cause });
    };
  `);
  const launcher = join(__dirname, '../scripts/staging/zoo-stage.js');
  await assert.rejects(promisify(execFile)(process.execPath, ['--require', preload, launcher, 'prepare-hosted'], {
    env: { ...configuration, ZOO_STAGE_HOSTED_INIT: '1' }, timeout: 5000,
  }), error => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, '');
    assert.equal(error.stderr, 'Staging operation stopped {"step":"connect-and-authenticate","code":18,"codeName":"AuthenticationFailed"}\n');
    return true;
  });
});

test('database-only hosted health listens on all interfaces and exposes no staging identifiers', async t => {
  const server = await serveHostedHealth(0);
  t.after(async () => {
    server.close();
    await once(server, 'close');
  });
  const { address, port } = server.address();
  assert.equal(address, '0.0.0.0');
  const response = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'Staging database ready\n');
  const unrelated = await fetch(`http://127.0.0.1:${port}/other`);
  assert.equal(unrelated.status, 404);
});

test('an independently supplied app manifest and valid battle PNG are recognized', async t => {
  const root = await mkdtemp(join(tmpdir(), 'zoo-sample-assets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifest = join(root, 'test-app.json');
  await writeFile(manifest, JSON.stringify({ applicationId: '1582344206175830028',
    species: { ant: { id: '1777777777777777777', name: 'ant_test', animated: false } } }));
  const { createCanvas } = require('@napi-rs/canvas');
  await mkdir(join(root, 'battle'));
  await writeFile(join(root, 'battle', 'ant.png'), createCanvas(16, 16).toBuffer('image/png'));
  const report = await inventory(root, manifest);
  assert.equal(report.applicationId, '1582344206175830028');
  assert.equal(report.summary.battlePng.ready, 1);
  assert.equal(report.summary.discordMappings.ready, 1);
  assert.equal(report.complete, false);
});

test('the shipped artwork covers exactly the catalog with 128×128 files', async () => {
  const root = join(__dirname, '../assets/zoo');
  const manifest = join(__dirname, '../staging/zoo-v2/discord-emoji.staging.json');
  const { summary, records, errors } = await inventory(root, manifest);
  assert.equal(summary.species, 170);
  assert.deepEqual(errors, []);
  assert.deepEqual(summary.battlePng, { ready: 170, missing: 0, invalid: 0 });
  assert.deepEqual(summary.staticEmoji, { ready: 140, missing: 0, invalid: 0 });
  assert.deepEqual(summary.animatedEmoji, { ready: 30, missing: 0, invalid: 0 });
  for (const { battle, emoji } of records) {
    assert.deepEqual([battle.width, battle.height, emoji.width, emoji.height], [128, 128, 128, 128]);
  }
  for (const [folder, key] of [['battle', 'battleFile'], ['emoji', 'emojiFile']]) {
    const files = await readdir(join(root, folder));
    assert.deepEqual(files.sort(), records.map(record => record[key].split('/')[1]).sort());
  }
});

test('commerce requires the exact Trading and Core flags independently of Final', () => {
  const { tradingEnabled } = require('../utils/zoo/trading');
  const { finalEnabled } = require('../utils/zoo/finalRules');
  for (const core of ['0', '1']) for (const trading of ['0', '1']) for (const final of ['0', '1']) {
    const env = { ZOO_V2_ENABLED: core, ZOO_V2_TRADING: trading, ZOO_V2_FINAL: final };
    assert.equal(tradingEnabled(env), core === '1' && trading === '1');
    assert.equal(finalEnabled(env), core === '1' && final === '1');
  }
  for (const value of [undefined, '', 'false', 'true', '01', ' 1 ', 1, true]) {
    assert.equal(tradingEnabled({ ZOO_V2_ENABLED: '1', ZOO_V2_TRADING: value }), false);
  }
});

test('disabled commerce commands return localized replies and disappear from active help', async t => {
  const { commerceEnvironment } = require('../scripts/test-support/zoo-commerce.cjs');
  commerceEnvironment(t);
  process.env.ZOO_V2_TRADING = '0';
  const { commands } = require('../commands/zoo/v2');
  const help = require('../commands/utility/general').find(command => command.names.includes('help'));
  const replies = [];
  const message = { id: 'synthetic-command', author: { id: 'synthetic-actor' },
    async reply(value) { replies.push(value.content ?? value); } };
  for (const [name, steps] of [['trade', ['start', 'offer', 'accept', 'confirm']], ['market', ['list', 'buy']], ['auction', ['list', 'bid']]]) {
    for (const step of steps) {
      const command = commands.find(entry => entry.names.includes(name));
      await command.execute(message, [step], { lang: 'en' });
      assert.equal(replies.at(-1), 'Trading, Market and Auction are currently disabled.');
      await command.execute(message, [step], { lang: 'mm' });
      assert.equal(replies.at(-1), 'အရောင်းအဝယ်စနစ်ကို ဖွင့်မထားသေးပါ။');
    }
  }
  await help.execute(message, ['zoo'], { lang: 'en' });
  assert.doesNotMatch(replies.at(-1), /ktrade|kmarket|kauction/);
  process.env.ZOO_V2_TRADING = '1';
  await help.execute(message, ['zoo'], { lang: 'en' });
  assert.match(replies.at(-1), /ktrade.*kmarket.*kauction/);
});
