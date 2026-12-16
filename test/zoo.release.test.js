'use strict';

const assert = require('node:assert/strict');
const { mkdir, mkdtemp, readdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { inventory, gifDimensions } = require('../scripts/staging/zoo-assets');
const { permitsGuildEvent, stageTarget, hostedTarget, verifyHostedRoles, verifyBot } = require('../scripts/staging/zoo-stage');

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

test('hosted stage preflight requires a distinct pinned host and staging-only role', () => {
  const fixture = { ZOO_STAGE_HOSTED_APPROVED: '1', ZOO_STAGE_DB: 'zoo_stage_live',
    ZOO_STAGE_MONGO_HOST: 'staging.example.test', ZOO_PRODUCTION_MONGO_HOST: 'production.example.test',
    ZOO_STAGE_REPLICA: 'stagingReplica', PORT: '10000',
    ZOO_STAGE_MONGO_URI: 'mongodb+srv://fixture:example@staging.example.test/zoo_stage_live?retryWrites=true&w=majority' };
  assert.equal(hostedTarget(fixture).setName, 'stagingReplica');
  assert.throws(() => hostedTarget({ ...fixture, ZOO_STAGE_HOSTED_APPROVED: '0' }), /approval gate is closed/);
  assert.throws(() => hostedTarget({ ...fixture, ZOO_PRODUCTION_MONGO_HOST: fixture.ZOO_STAGE_MONGO_HOST }), /separate MongoDB hostname/);
  for (const bad of ['mongodb+srv://fixture:example@production.example.test/zoo_stage_live',
    'mongodb+srv://fixture:example@staging.example.test/production',
    'mongodb+srv://fixture:example@staging.example.test/zoo_stage_live?tls=false',
    'mongodb+srv://fixture:example@staging.example.test/zoo_stage_live?srvServiceName=other']) {
    assert.throws(() => hostedTarget({ ...fixture, ZOO_STAGE_MONGO_URI: bad }), /pinned TLS SRV host and staging database/);
  }
  const authInfo = { authenticatedUsers: [{ user: 'fixture' }], authenticatedUserRoles: [{ db: 'zoo_stage_live', role: 'readWrite' }] };
  assert.doesNotThrow(() => verifyHostedRoles({ authInfo }, 'zoo_stage_live'));
  assert.throws(() => verifyHostedRoles({ authInfo }, 'another_db'), /single readWrite role/);
  authInfo.authenticatedUserRoles.push({ db: 'admin', role: 'readAnyDatabase' });
  assert.throws(() => verifyHostedRoles({ authInfo }, 'zoo_stage_live'), /single readWrite role/);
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
