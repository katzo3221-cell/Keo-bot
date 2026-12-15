'use strict';

const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { inventory, gifDimensions } = require('../scripts/staging/zoo-assets');
const { permitsGuildEvent, stageTarget, verifyBot } = require('../scripts/staging/zoo-stage');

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
    ZOO_STAGE_OWNER_ID: '444444444444444444' };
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
