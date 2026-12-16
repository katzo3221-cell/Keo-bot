'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { applicationId } = require('../staging/zoo-v2/discord-emoji.staging.json');
const { upload } = require('../scripts/staging/zoo-upload-emojis');

const ant = { id: 'ant', name: 'zoo_ant_sample', type: 'png', animated: false, data: Buffer.from('ant') };
const dragon = { id: 'voiddragon', name: 'zoo_voiddragon_sample', type: 'gif', animated: true, data: Buffer.from('dragon') };
const fixtureAnt = { id: '1777777777777777777', name: ant.name, animated: false };
const fixtureDragon = { id: '1777777777777777778', name: dragon.name, animated: true };
const otherId = '1888888888888888888';
const path = `/api/v10/applications/${applicationId}/emojis`;

function fixture({ bot = applicationId, application = applicationId, items = [], create } = {}) {
  const calls = [];
  const saved = [];
  const waits = [];
  const options = {
    token: 'test-fixture', botId: applicationId,
    save: async manifest => saved.push(structuredClone(manifest)),
    sleep: async ms => waits.push(ms),
    request: async (url, request) => {
      const address = new URL(url);
      assert.equal(address.origin, 'https://discord.com');
      assert.equal(request.headers.Authorization, 'Bot test-fixture');
      assert.equal(request.redirect, 'error');
      calls.push([request.method, address.pathname]);
      if (address.pathname === '/api/v10/users/@me') return Response.json({ id: bot, bot: true });
      if (address.pathname === '/api/v10/oauth2/applications/@me') return Response.json({ id: application });
      assert.equal(address.pathname, path);
      if (request.method === 'GET') return Response.json({ items });
      return create(JSON.parse(request.body));
    },
  };
  return { calls, saved, waits, options };
}

test('the uploader blocks incorrect identities before listing or creating application emojis', async () => {
  for (const override of [{ bot: otherId }, { application: otherId }]) {
    const { options, calls, saved } = fixture(override);
    await assert.rejects(upload([ant], options), /wrong (bot|application)/);
    assert.ok(calls.every(([method, route]) => method === 'GET' && route !== path));
    assert.equal(saved.length, 0);
  }
  const { options, calls } = fixture();
  await assert.rejects(upload([ant], { ...options, botId: otherId }), /pinned/);
  assert.deepEqual(calls, []);
});

test('the uploader respects Discord retry_after and resumes from the app after an uncertain POST', async () => {
  const items = [fixtureAnt];
  let attempts = 0;
  const first = fixture({ items, async create(payload) {
    attempts++;
    assert.deepEqual(payload, { name: dragon.name, image: 'data:image/gif;base64,ZHJhZ29u' });
    if (attempts === 1) return Response.json({ retry_after: 1.25 }, { status: 429 });
    items.push(fixtureDragon);
    throw new Error('response lost after creation');
  } });
  await assert.rejects(upload([ant, dragon], first.options), /reconcile/);
  assert.equal(attempts, 2);
  assert.deepEqual(first.waits, [1250]);
  assert.deepEqual(first.saved, [{ applicationId, species: { ant: fixtureAnt, voiddragon: null } }]);

  const resumed = fixture({ items });
  assert.deepEqual(await upload([ant, dragon], resumed.options), { reused: 2, created: 0 });
  assert.deepEqual(resumed.saved, [{ applicationId, species: { ant: fixtureAnt, voiddragon: fixtureDragon } }]);
  assert.ok(resumed.calls.every(([method]) => method === 'GET'));
});

test('new emoji records are checkpointed from Discord responses', async () => {
  const { options, saved } = fixture({ async create() { return Response.json(fixtureAnt, { status: 201 }); } });
  assert.deepEqual(await upload([ant], options), { reused: 0, created: 1 });
  assert.deepEqual(saved, [
    { applicationId, species: { ant: null } },
    { applicationId, species: { ant: fixtureAnt } },
  ]);
});

test('the uploader rejects duplicate names or conflicting animation state before creation', async () => {
  for (const items of [[fixtureAnt, { ...fixtureAnt, id: otherId }], [{ ...fixtureAnt, animated: true }]]) {
    const { options, calls, saved } = fixture({ items });
    await assert.rejects(upload([ant, dragon], options), /Duplicate|Unexpected/);
    assert.ok(calls.every(([method]) => method === 'GET'));
    assert.equal(saved.length, 0);
  }
});
