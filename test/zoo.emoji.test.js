'use strict';

const assert = require('node:assert/strict');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { species, byId } = require('../data/zoo/catalog');
const { isAnimated, parseEmojiManifest } = require('../data/zoo/emoji-manifest');
const { createEmojiResolver, warmZooEmojis } = require('../utils/zoo/discord-emoji');
const { commands, replacements, zooPages } = require('../commands/zoo/v2');
const battle = require('../utils/zoo/battleService');
const stagingManifest = require('../staging/zoo-v2/discord-emoji.staging.json');

const applicationId = '1900000000000000000';
const manifest = {
  applicationId,
  species: Object.fromEntries(species.map((animal, i) => [animal.id, {
    id: String(1800000000000000000n + BigInt(i)), name: `zoo_${animal.id}`, animated: isAnimated(animal),
  }])),
};

function applicationFor(emoji, id = applicationId) {
  return { id, emojis: { async fetch(key, config) {
    assert.equal(key, undefined);
    assert.deepEqual(config, { cache: false });
    return emoji();
  } } };
}

test('the staging application manifest covers all 170 catalog species', () => {
  assert.equal(stagingManifest.applicationId, '1582344206175830028');
  assert.deepEqual(Object.keys(stagingManifest.species), species.map(animal => animal.id));
  const result = parseEmojiManifest(stagingManifest);
  assert.equal(result.entries.size, 170);
  assert.equal(result.invalid.size, 0);
  assert.equal([...result.entries.values()].filter(entry => entry.animated).length, 30);
  assert.deepEqual(result.errors, []);
});

test('all 170 species render an application-verified static or animated emoji', async () => {
  let fetches = 0;
  const application = applicationFor(() => {
    fetches++;
    return new Map(Object.values(stagingManifest.species).map(emoji => [emoji.id, emoji]));
  }, stagingManifest.applicationId);
  const resolver = createEmojiResolver(application, { read: async () => stagingManifest });
  assert.equal(resolver.get('ant'), byId.ant.emoji);
  await resolver.refresh();
  assert.equal(fetches, 1);
  for (const animal of species) {
    const entry = stagingManifest.species[animal.id];
    assert.equal(resolver.get(animal.id), `<${entry.animated ? 'a' : ''}:${entry.name}:${entry.id}>`);
  }
  assert.equal(resolver.get('zoo-boss'), '🐲');
});

test('team, select and formation replies use verified emojis and keep Unique serials and fallbacks', async t => {
  const oldGate = process.env.ZOO_V2_ENABLED;
  const oldFile = process.env.ZOO_DISCORD_EMOJI_MANIFEST;
  t.after(() => {
    if (oldGate === undefined) delete process.env.ZOO_V2_ENABLED;
    else process.env.ZOO_V2_ENABLED = oldGate;
    if (oldFile === undefined) delete process.env.ZOO_DISCORD_EMOJI_MANIFEST;
    else process.env.ZOO_DISCORD_EMOJI_MANIFEST = oldFile;
  });
  process.env.ZOO_V2_ENABLED = '1';
  process.env.ZOO_DISCORD_EMOJI_MANIFEST = join(__dirname, '../staging/zoo-v2/discord-emoji.staging.json');
  const { ant, voiddragon } = stagingManifest.species;
  const client = { application: applicationFor(() => new Map([[ant.id, ant], [voiddragon.id, voiddragon]]), stagingManifest.applicationId) };
  await warmZooEmojis(client);
  const english = { lang: 'en', zooV2: { version: 2, team: ['ant', 'bee', '1:voiddragon:001'] } };
  const burmese = { ...english, lang: 'mm' };
  const message = { id: 'test-team', author: { id: 'fixture' }, client, async reply(payload) { return payload.content; } };
  const team = replacements.find(entry => entry.names.includes('team'));
  const select = replacements.find(entry => entry.names.includes('select'));
  const formation = commands.find(entry => entry.names.includes('formation'));
  const labels = [`<:${ant.name}:${ant.id}> \`ant\``, `${byId.bee.emoji} \`bee\``,
    `<a:${voiddragon.name}:${voiddragon.id}> \`voiddragon\` (\`1:voiddragon:001\`)`];
  assert.equal(await team.execute(message, [], english), labels.join(' · '));
  assert.equal(await select.execute(message, [], burmese), labels.join(' · '));
  const save = t.mock.method(battle, 'setTeam', async (_action, picks) => ({ team: picks }));
  assert.equal(await team.execute(message, ['set', ...english.zooV2.team], english), `Team saved. ${labels.join(' · ')}`);
  assert.equal(await select.execute(message, ['add', ...english.zooV2.team], burmese), `အသင်း သိမ်းဆည်းပြီးပါပြီ။ ${labels.join(' · ')}`);
  assert.equal(await formation.execute(message, [], burmese), `ရှေ့ / နောက် / နောက် · ${labels.join(' / ')}`);
  assert.equal(await formation.execute(message, ['3','1','2'], english), [labels[2], labels[0], labels[1]].join(' / '));
  assert.deepEqual(save.mock.calls.map(call => call.arguments[1]), [english.zooV2.team, english.zooV2.team,
    ['1:voiddragon:001', 'ant', 'bee']]);
  assert.equal(await team.execute(message, ['clear'], english), 'Team cleared.');
  const empty = { ...english, zooV2: { version: 2, team: [] } };
  assert.match(await team.execute(message, [], empty), /No team selected/);
  assert.equal(await formation.execute(message, [], empty), 'No team selected.');
  assert.equal(await team.execute(message, [], { ...english, zooV2: { version: 2, team: ['1:unknown:001'] } }), '🐲 \`1:unknown:001\`');
});

test('unavailable, deleted, wrong-application, and unverified emojis fall back without blocking replies', async () => {
  const ant = manifest.species.ant;
  const dragon = manifest.species.voiddragon;
  let now = 0;
  let fetches = 0;
  let fail = false;
  const remote = new Map([[ant.id, { ...ant, animated: null }], [dragon.id, { ...dragon, available: false }]]);
  const api = applicationFor(() => { fetches++; if (fail) throw Error('offline'); return remote; });
  const resolver = createEmojiResolver(api, { read: async () => manifest, now: () => now });
  await resolver.refresh();
  assert.equal(resolver.get('ant'), `<:${ant.name}:${ant.id}>`);
  assert.equal(resolver.get('voiddragon'), byId.voiddragon.emoji);
  assert.equal(resolver.get('bee'), byId.bee.emoji);
  remote.delete(ant.id);
  now += 300000;
  assert.equal(resolver.get('ant'), byId.ant.emoji);
  await resolver.refresh();
  assert.equal(resolver.get('ant'), byId.ant.emoji);
  assert.equal(fetches, 2);
  fail = true;
  now += 300000;
  await resolver.refresh();
  assert.equal(resolver.get('ant'), byId.ant.emoji);
  assert.equal(fetches, 3);

  let unownedFetches = 0;
  const unexpected = () => { unownedFetches++; return new Map(); };
  const wrong = createEmojiResolver(applicationFor(unexpected, stagingManifest.applicationId), { read: async () => manifest });
  await wrong.refresh();
  assert.equal(wrong.get('ant'), byId.ant.emoji);

  const pendingManifest = { applicationId, species: { ant: null } };
  const omitted = createEmojiResolver(applicationFor(unexpected), { read: async () => pendingManifest });
  await omitted.refresh();
  assert.equal(omitted.get('ant'), byId.ant.emoji);
  assert.equal(unownedFetches, 0);
});

test('malformed records and duplicate Discord IDs cannot replace Unicode', () => {
  const valid = manifest.species.ant;
  const parsed = parseEmojiManifest({ applicationId, species: {
    ant: valid, bee: { ...valid, name: 'bee_copy' }, fox: { ...manifest.species.fox, name: '@everyone' },
    voiddragon: { ...manifest.species.voiddragon, animated: false }, fake: {},
  } });
  assert.deepEqual([...parsed.invalid].sort(), ['ant', 'bee', 'fox', 'voiddragon']);
  assert.equal(parsed.entries.size, 0);
  assert.deepEqual(parsed.errors, ['Unknown emoji species: fake']);
});

test('long emoji inventory rows are paginated within the Discord embed limit', () => {
  const row = ' <:abcdef_123456789012345678901234:1888888888888888888> ×9007199254740991 `celestiallord`'.repeat(5);
  const rows = Array(23).fill(row);
  const pages = zooPages(rows);
  assert.ok(pages.every(page => page.length > 0 && page.length <= 4096));
  assert.deepEqual(pages.flatMap(page => page.split('\n')), rows);
  assert.deepEqual(zooPages(['z'.repeat(4096)]), ['z'.repeat(4096)]);
});

test('the Zoo skills reply uses the verified emoji only while the Zoo gate is enabled', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'zoo-emoji-reply-'));
  const file = join(directory, 'manifest.json');
  await writeFile(file, JSON.stringify(manifest));
  const oldGate = process.env.ZOO_V2_ENABLED;
  const oldFile = process.env.ZOO_DISCORD_EMOJI_MANIFEST;
  t.after(async () => {
    if (oldGate === undefined) delete process.env.ZOO_V2_ENABLED;
    else process.env.ZOO_V2_ENABLED = oldGate;
    if (oldFile === undefined) delete process.env.ZOO_DISCORD_EMOJI_MANIFEST;
    else process.env.ZOO_DISCORD_EMOJI_MANIFEST = oldFile;
    await rm(directory, { recursive: true, force: true });
  });
  process.env.ZOO_V2_ENABLED = '1';
  process.env.ZOO_DISCORD_EMOJI_MANIFEST = file;
  const ant = manifest.species.ant;
  const client = { application: applicationFor(() => new Map([[ant.id, ant]])) };
  await warmZooEmojis(client);
  const replies = [];
  const message = { id: 'fixture', author: { id: 'actor' }, client, reply: async payload => replies.push(payload.content) };
  const user = { lang: 'en', zooV2: { version: 2, discoveries: { ant: {} } } };
  const battle = replacements.find(command => command.names.includes('battle'));
  await battle.execute(message, ['skills', 'ant'], user);
  assert.ok(replies[0].startsWith(`<:${ant.name}:${ant.id}> Ant`));
  process.env.ZOO_V2_ENABLED = '0';
  await battle.execute(message, ['skills', 'ant'], user);
  assert.ok(replies[1].startsWith(`${byId.ant.emoji} Ant`));
});
