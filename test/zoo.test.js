'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { config, validateWeights } = require('../data/zoo/config');
const catalog = require('../data/zoo/catalog');
const original = require('../data/animals');
const rules = require('../utils/zoo/rules');
const { migrateUser, newState, auditUser, storeEquipment } = require('../utils/zoo/migration');
const { equip } = require('../utils/zoo/hunting');
const { simulate, levelBonus, stats, applyStatus } = require('../utils/zoo/battle');
const { searchLimits, matchesRanked, elo, softReset } = require('../utils/zoo/battleService');
const { myanmarDay, myanmarWeek } = require('../utils/zoo/unique');
const { render } = require('../utils/zoo/render');
const { generator } = require('../utils/zoo/random');

const near = (actual, value) => assert.ok(Math.abs(actual - value) < 1e-8, `expected ${value}, got ${actual}`);

test('catalog validates exact species and skill totals, original IDs, role counts and zones', () => {
  assert.equal(catalog.species.length, 170);
  assert.deepEqual(catalog.rankOrder.map(rank => catalog.byRank[rank].length), [30,25,20,18,15,12,10,8,7,5]);
  const skills = catalog.species.flatMap(animal => [animal.active.name, animal.passive.name]);
  assert.equal(skills.length, 340);
  assert.equal(new Set(skills).size, 340);
  assert.deepEqual(catalog.roles, { A:30,T:42,S:32,H:36,B:30 });
  for (const animal of original) assert.ok(catalog.byId[animal.id]);
  assert.equal(Object.keys(catalog.byZone).length, 10);
  assert.equal(catalog.byId.goldunicorn.price, original.find(x => x.id === 'goldunicorn').price);
});

test('published economy checkpoints follow the approved tables', () => {
  validateWeights(rules.baseWeights, 100);
  const expected = config.ranks.reduce((value, rank) => value + rank.price * rank.weight / 100, 0);
  near(expected, 86.85);
  near(expected - config.hunt.cost, 76.85);
  near((expected - 5 * 0.45 - 15 * 0.25) / 0.3 * 0.2, 53.9);
  near((1000 + 4000) / 2 * 0.4, 1000);
  near((80 + 200) / 2 * 0.3, 42);
  const rewards = rules.collection(newState(true)).rewards;
  assert.equal(rewards.length, 27);
  assert.equal(rewards.reduce((sum, reward) => sum + reward.coins, 0), 4376000);
  assert.equal(Array.from({ length: 49 }, (_, level) => (level + 1) * 100).reduce((a, b) => a + b), 122500);
  assert.equal(Array.from({ length: 49 }, (_, level) => (level + 2) * 1000).reduce((a, b) => a + b), 1274000);
  assert.equal(catalog.unique.reduce((sum, animal) => sum + animal.supply, 0), 50);
  assert.equal(config.unique.capacity[2], 10);
  const earliest = Array.from({ length: 50 }, (_, index) => index + 1)
    .find(day => 20 * day + 50 * Math.floor(day / 7) >= config.unique.craftCost);
  assert.equal(earliest, 38);
});

test('all equipment means, weight boundaries and maximum catch are correct', () => {
  const means = [1];
  for (let rank = 1; rank <= 7; rank++) {
    const { bonus: net } = rules.equipment[`02${rank}`];
    const crystal = rules.equipment[`03${rank}`];
    means.push(crystal.bonus.reduce((value, chance, i) => value + Math.min(1 + net + i, 10) * chance / 100, 0));
  }
  means.forEach((value, index) => near(value, [1,2.5,2.9,4.3,4.7,6.2,6.72,8.5][index]));
  assert.equal(rules.catchCount(rules.equipment['027'], rules.equipment['037'], () => 0.99999), 10);
  assert.equal(rules.catchCount(rules.equipment['027'], rules.equipment['037'], () => 0), 7);
  assert.throws(() => validateWeights([60, 41], 100));
  assert.throws(() => rules.rankWeights({ clover: 100 }));
  const weights = rules.rankWeights({ clover: 1, social: 0.1 });
  near(weights[0] / weights[1], 45 / 25);
  near(weights[8], 0.045);
  near(weights[9], 0.005);
});

test('pity triggers on the exact roll, prioritizes DV and preserves higher natural catches', () => {
  for (const [rank, [soft, hard]] of Object.entries(config.pity)) {
    const pity = { L: 0, M: 0, DV: 0, [rank]: hard - 2 };
    assert.equal(rules.rollRank(pity, {}, () => 0), 'C');
    assert.equal(pity[rank], hard - 1);
    assert.equal(rules.rollRank(pity, {}, () => 0), rank);
    assert.equal(pity[rank], 0);
    const index = catalog.rankOrder.indexOf(rank);
    near(rules.rankWeights({ pity: { [rank]: soft - 1 } })[index], rules.baseWeights[index]);
    near(rules.rankWeights({ pity: { [rank]: hard - 1 } })[index], 3 * rules.baseWeights[index]);
  }
  const all = { L: 499, M: 1999, DV: 9999 };
  assert.equal(rules.rollRank(all, {}, () => 0), 'DV');
  assert.deepEqual(all, { L: 0, M: 0, DV: 0 });
  assert.equal(rules.rollRank({ L: 499 }, {}, () => 0.999999), 'CL');
});

test('species pools preserve approved conditional probabilities and crate exclusions', () => {
  assert.equal(rules.speciesForRank('C', '09', null, () => 0).id, 'ant');
  const divine = catalog.byRank.DV;
  assert.equal(rules.speciesForRank('DV', '09', divine[0].id, () => 0.39), divine[0]);
  assert.equal(rules.speciesForRank('DV', '09', divine[0].id, () => 0.41), divine[1]);
  divine.forEach((animal, i) => near(rules.speciesProbability(animal, '09', divine[0].id), i ? 0.1 : 0.4));
  catalog.byRank.CL.forEach((animal, i) => near(rules.speciesProbability(animal, '10', 'stardragon'), i ? 0.15 : 0.4));
  const rng = generator('crate-distribution');
  let animalCount = 0;
  for (let i = 0; i < 10000; i++) {
    const reward = rules.rollCrate(rng);
    if (reward.animal) {
      assert.equal(reward.animal.kind, 'active');
      assert.ok(!['C','U'].includes(reward.animal.rank));
      animalCount++;
    }
    if (reward.item) assert.ok(reward.item.rank >= 4);
  }
  assert.ok(animalCount > 1800 && animalCount < 2200);
});

test('migration preserves original data and maps Legacy ownership, history and remaining durability', () => {
  const ant = original.find(animal => animal.id === 'ant');
  const fairy = original.find(animal => animal.id === 'fairy');
  const user = { balance: 12345, level: 8, exp: 301, battleLevel: 4, battleExp: 83,
    zoo: { [ant.name]: 5, ant: 2, [fairy.name]: 3, unknown: 11 },
    collectedAnimals: ['trex', 'lizard', 'unknown'], battleTeam: ['ant','fairy','ant'],
    items: ['bow2','net'], itemUses: { bow2: 6, net: 18 }, storedItems: { luck2: 2, orb7: 1 }, huntCount: 42 };
  const before = structuredClone(user);
  const { state } = migrateUser(user);
  assert.deepEqual(user, before);
  assert.deepEqual(state.owned, { ant: 7, fairy: 3 });
  assert.equal(state.discoveries.trex.at, null);
  assert.equal(state.historicalHuntsKnown, false);
  assert.equal(state.huntsSinceVerification, 42);
  assert.deepEqual(state.team, ['ant','fairy']);
  assert.equal(state.equipped.clover.durability, 6);
  storeEquipment(state, '013', 5);
  equip(state, rules.equipment['013']);
  assert.equal(state.equipment['012'][6], 1);
  equip(state, rules.equipment['012'], 6);
  assert.equal(state.equipped.clover.durability, 6);
  assert.equal(state.equipment['013'][5], 1);
  assert.equal(auditUser(user, state).after.balance, user.balance);
  assert.ok(state.quarantine.some(entry => entry.key === 'unknown' && entry.value === 11));
  assert.equal(migrateUser({ ...user, zooV2: state }).changed, false);
});

test('collection requirements use discovery instead of current inventory and exclude Legacy and Unique', () => {
  const zoo = newState(true);
  for (const animal of catalog.species) zoo.discoveries[animal.id] = { source: 'test' };
  const result = rules.collection(zoo);
  assert.equal(result.count, 150);
  assert.equal(result.title, 'Ultimate Collector');
  assert.equal(result.rewards.filter(entry => entry.earned).length, 27);
  assert.deepEqual(rules.unlockedZones(15, 59).map(zone => zone.id), ['01','02','03','04','05','06','07','08','09']);
});

test('strict integer parsing, cumulative market taxes and Myanmar day/week boundaries', () => {
  for (const invalid of ['0','-1','1.1',' 1','1e3','1abc','9007199254740992']) assert.throws(() => rules.positiveInt(invalid));
  assert.equal(rules.positiveInt('9007199254740991'), Number.MAX_SAFE_INTEGER);
  assert.throws(() => rules.safeAdd(Number.MAX_SAFE_INTEGER, 1));
  assert.throws(() => rules.safeProduct(Number.MAX_SAFE_INTEGER, 2));
  let tax = 0;
  for (let i = 0; i < 100; i++) tax += rules.cumulativeTax(i, 1, 5);
  assert.equal(tax, 5);
  assert.equal(myanmarDay(new Date('2026-12-13T17:29:59Z')), '2026-12-13');
  assert.equal(myanmarWeek(new Date('2026-12-13T17:30:00Z')), '2026-12-14');
});

test('seeded battle is deterministic, uses only primary stat level bonuses, and handles malformed teams', () => {
  const left = { ids: ['ant','tiger','moth'], level: 50 };
  const right = { ids: ['abyss','mole','tiger'] };
  const options = { seed: 'split-rng', trace: true };
  assert.throws(() => simulate(left, right, options), /Invalid battle team/);
  for (const ids of [['ant','ant','tiger'], ['voiddragon','eternalfox','mole'], ['ant'], ['__proto__','mole','tiger']]) {
    assert.throws(() => simulate(left, { ids }, options), /Invalid battle team/);
  }
  right.ids[0] = 'eternalfox';
  const result = simulate(left, right, options);
  assert.deepEqual(result, simulate(left, right, options));
  assert.ok(result.rounds <= 12);
  assert.ok(result.events.every(event => event.energy >= 0 && event.energy <= 100));
  near(levelBonus(50), 0.4);
  near(levelBonus(50, true), 0.2);
  const level50 = stats(catalog.byId.ant, 50);
  assert.equal(level50.hp, Math.round(910 * 1.4));
  assert.deepEqual([level50.spd,level50.crit,level50.acc,level50.eva], [63,5,95,2]);
});

test('status application refreshes, P8 blocks the first status, control protection is shared', () => {
  const unit = { hp: 10, species: catalog.byId.unicorn, used: new Set(), effects: {}, control: null, protected: false };
  assert.equal(applyStatus(unit, 'poison', 10, 1), false);
  assert.equal(applyStatus(unit, 'poison', 10, 2), true);
  unit.effects.poison.remaining = 1;
  assert.equal(applyStatus(unit, 'poison', 10, 3), true);
  assert.equal(unit.effects.poison.remaining, 2);
  assert.equal(applyStatus(unit, 'freeze', 0, 3), true);
  assert.equal(applyStatus(unit, 'stun', 0, 3), false);
  unit.control = null;
  unit.protected = true;
  assert.equal(applyStatus(unit, 'stun', 0, 4), false);
});

test('seeded combat covers revive, ticks, energy and the final render', async t => {
  // This tests rendering behavior at normal pressure, not the shared test runner's RSS.
  // The dedicated memory guard/pressure regressions and measured harness remain real.
  t.mock.method(require('../utils/zoo/memory'), 'memoryPressure', () => 'normal');
  const left = { ids: ['genesisphoenix','ant','snail'] };
  const right = { ids: ['infinitedragon','hyena','tiger'] };
  const samples = [];
  for (let i = 0; i < 15; i++) samples.push(simulate(left, right, { seed: `statuses:${i}`, trace: true }));
  const events = samples.flatMap(sample => sample.events);
  assert.ok(events.some(event => event.type === 'revive'));
  assert.ok(events.some(event => event.type === 'poison' || event.type === 'burn'));
  assert.ok(events.some(event => event.type === 'active' && event.energy === 0));
  assert.ok(events.every(event => event.energy <= 100));
  const png = await render(samples[0]);
  assert.deepEqual(png.subarray(0, 8), Buffer.from([137,80,78,71,13,10,26,10]));

  const { createCanvas, loadImage } = require('@napi-rs/canvas');
  const { join } = require('node:path');
  const first = samples[0].teams[0][0].id;
  const sprite = await loadImage(join(__dirname, `../assets/zoo/battle/${first}.png`));
  const expected = createCanvas(32, 32).getContext('2d');
  expected.fillStyle = '#111930';
  expected.fillRect(0, 0, 32, 32);
  expected.drawImage(sprite, 0, 0, 32, 32);
  const actual = createCanvas(720, 480).getContext('2d');
  actual.drawImage(await loadImage(png), 0, 0);
  assert.deepEqual(actual.getImageData(28, 115, 32, 32).data, expected.getImageData(0, 0, 32, 32).data);
});

test('final Canvas uses one surface and one encode at a time during a burst', async t => {
  // This tests rendering behavior at normal pressure, not the shared test runner's RSS.
  // The dedicated memory guard/pressure regressions and measured harness remain real.
  t.mock.method(require('../utils/zoo/memory'), 'memoryPressure', () => 'normal');
  const canvas = require('@napi-rs/canvas');
  const create = canvas.createCanvas;
  const decode = t.mock.method(canvas, 'loadImage');
  let surfaces = 0;
  let encoding = 0;
  let maximum = 0;
  t.mock.method(canvas, 'createCanvas', (...args) => {
    surfaces++;
    const native = create(...args);
    return {
      getContext: (...options) => native.getContext(...options),
      async encode(...options) {
        maximum = Math.max(maximum, ++encoding);
        try { return await native.encode(...options); } finally { encoding--; }
      },
    };
  });
  const left = { ids: ['genesisphoenix', 'bee', 'snail'] };
  const right = { ids: ['infinitedragon', 'hyena', 'lynx'] };
  const images = await Promise.all(Array.from({ length: 24 }, (_, i) =>
    render(simulate(left, right, { seed: `burst:${i}` }))));
  const pngs = images.filter(Boolean);
  assert.ok(pngs.length > 0 && pngs.length <= 7);
  assert.ok(images.slice(7).every(result => result === null));
  assert.equal(surfaces, 1);
  assert.equal(maximum, 1);
  for (const png of pngs) assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [720, 480]);
  const loaded = decode.mock.callCount();
  assert.ok(loaded > 0 && loaded <= left.ids.length + right.ids.length);
  assert.ok(await render(simulate(left, right, { seed: 'warm-after-burst' })));
  assert.equal(decode.mock.callCount(), loaded);
});

test('a running render can still attach after a queued battle times out', async t => {
  // This tests rendering behavior at normal pressure, not the shared test runner's RSS.
  // The dedicated memory guard/pressure regressions and measured harness remain real.
  t.mock.method(require('../utils/zoo/memory'), 'memoryPressure', () => 'normal');
  const canvas = require('@napi-rs/canvas');
  const create = canvas.createCanvas;
  const encoding = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const logs = t.mock.method(console, 'info', () => {});
  let encodes = 0;
  t.mock.method(canvas, 'createCanvas', (...args) => {
    const surface = create(...args);
    return {
      getContext: (...options) => surface.getContext(...options),
      async encode(...options) {
        encodes++;
        encoding.resolve();
        await resume.promise;
        return surface.encode(...options);
      },
    };
  });
  const outcome = { winner: 0, rounds: 1, teams: [[{ id: 'ant', hp: 50, maxHp: 100 }]] };
  const first = render(outcome);
  await encoding.promise;
  const waiting = render(outcome);
  try {
    await delay(1450);
    assert.equal(await waiting, null);
    assert.equal(encodes, 1);
    assert.ok(logs.mock.calls.some(({ arguments: [, metadata] }) => metadata?.event === 'queue-timeout'));
  } finally {
    resume.resolve();
  }
  assert.equal((await first).readUInt32BE(16), 720);
});

test('a settled battle reply attaches the PNG or falls back to the same text when Discord rejects it', async t => {
  // This tests rendering behavior at normal pressure, not the shared test runner's RSS.
  // The dedicated memory guard/pressure regressions and measured harness remain real.
  t.mock.method(require('../utils/zoo/memory'), 'memoryPressure', () => 'normal');
  const battle = require('../utils/zoo/battleService');
  const { replacements } = require('../commands/zoo/v2');
  const command = replacements.find(entry => entry.names[0] === 'battle');
  const result = { coins: 80, battleExp: 7, outcome: { winner: 0, rounds: 4,
    teams: [[{ id: 'ant', hp: 10, maxHp: 20 }], [{ id: 'bee', hp: 0, maxHp: 20 }]] } };
  const settled = structuredClone(result);
  const settlement = t.mock.method(battle, 'pve', async () => result);
  const logs = t.mock.method(console, 'info', () => {});
  const replies = [];
  let rejectAttachment = false;
  const message = { id: 'fixture-battle', author: { id: 'fixture' }, mentions: { users: { first: () => null } },
    async reply(payload) {
      replies.push(payload);
      if (rejectAttachment && payload.files) {
        throw Object.assign(new Error('sensitive fixture payload'), { code: 40005, status: 413 });
      }
    },
  };
  const user = { lang: 'en' };
  await command.execute(message, ['solo','easy'], user);
  assert.equal(replies[0].files[0].name, 'battle.png');
  assert.deepEqual([replies[0].files[0].attachment.readUInt32BE(16), replies[0].files[0].attachment.readUInt32BE(20)], [720, 480]);
  assert.match(replies[0].content, /Team 1 wins.*\n.*\n.*\n\+80 coins/);
  assert.equal(settlement.mock.callCount(), 1);

  rejectAttachment = true;
  await command.execute({ ...message, id: 'fixture-battle-2' }, ['solo','easy'], user);
  assert.ok(replies[1].files);
  assert.deepEqual(replies[2], { content: replies[0].content, allowedMentions: replies[0].allowedMentions });
  assert.equal(settlement.mock.callCount(), 2);
  assert.deepEqual(result, settled);
  const failure = logs.mock.calls.map(call => call.arguments[1]).find(metadata => metadata?.event === 'attachment-failed');
  assert.deepEqual(failure, { event: 'attachment-failed', durationMs: failure?.durationMs, discordCode: 40005, httpStatus: 413 });
});

test('the renderer classifies native, sprite and encoding failures without logging error payloads', async t => {
  // This tests rendering behavior at normal pressure, not the shared test runner's RSS.
  // The dedicated memory guard/pressure regressions and measured harness remain real.
  t.mock.method(require('../utils/zoo/memory'), 'memoryPressure', () => 'normal');
  const native = require('@napi-rs/canvas');
  const loader = require('node:module');
  const load = loader._load;
  const create = native.createCanvas;
  const logs = t.mock.method(console, 'info', () => {});
  const { renderTelemetry } = require('../utils/zoo/telemetry');
  const events = [];
  const record = details => events.push(details);
  renderTelemetry.subscribe(record);
  t.after(() => renderTelemetry.unsubscribe(record));
  const outcome = { winner: 0, rounds: 1, teams: [[{ id: 'astralleviathan', hp: 50, maxHp: 100 }]] };
  const privateError = new Error('private fixture text');
  const failLoad = t.mock.method(loader, '_load', function (request, ...args) {
    if (request === '@napi-rs/canvas') throw privateError;
    return load.call(this, request, ...args);
  });
  assert.equal(await render(outcome), null);
  failLoad.mock.restore();

  t.mock.method(native, 'loadImage', async () => { throw privateError; });
  assert.ok(await render(outcome), 'a failed sprite decode should still produce a PNG');
  t.mock.method(native, 'createCanvas', (...args) => {
    const surface = create(...args);
    return { getContext: (...options) => surface.getContext(...options), async encode() { throw privateError; } };
  });
  assert.equal(await render(outcome), null);
  for (const event of ['native-canvas-load', 'sprite-fallback', 'png-encode']) {
    assert.ok(events.some(details => details?.event === event), `missing ${event}`);
  }
  assert.ok(!JSON.stringify([events, logs.mock.calls.map(call => call.arguments[1])]).includes(privateError.message));
});

test('ranked configuration and rating arithmetic preserve the approved checkpoints', () => {
  assert.deepEqual(searchLimits(15000), [30000,150,0.05]);
  assert.equal(searchLimits(90000), null);
  assert.equal(matchesRanked({ elo: 1000, cpr: 100 }, { elo: 1100, cpr: 104 }, 1000, () => true), false);
  assert.equal(matchesRanked({ elo: 1000, cpr: 100 }, { elo: 1100, cpr: 104 }, 20000, () => true), true);
  assert.equal(elo(1000, 1000, 1), 1016);
  assert.equal(softReset(2200), 1600);
});

test('draw threshold and timed-out winner use initial team HP', () => {
  const draw = { ids: ['axolotl','camel','koala'], level: 1, strategy: 'Defensive' };
  const a = simulate(draw, draw, { seed: 'zoo-v2:675' });
  assert.equal(a.rounds, 12);
  assert.equal(a.winner, null);
  assert.ok(Math.abs(a.ratios[0] - a.ratios[1]) <= 0.005);
  const mirror = { ids: ['dog','turkey','hedgehog'] };
  const b = simulate(mirror, mirror, { seed: 'zoo-v2:3' });
  assert.equal(b.timeout, true);
  assert.equal(b.rounds, 12);
  assert.equal(b.winner, b.ratios[0] > b.ratios[1] ? 0 : 1);
});

test('the staged command registry preserves V1 aliases, catches conflicts and adds all Zoo paths', () => {
  const { readdirSync } = require('node:fs');
  const { join } = require('node:path');
  const { install, replacements } = require('../commands/zoo/v2');
  const commandRoot = join(__dirname, '..', 'commands');
  const registry = new Map();
  for (const file of readdirSync(commandRoot, { recursive: true }).filter(name => name.endsWith('.js'))) {
    const handlers = require(join(commandRoot, file));
    if (!Array.isArray(handlers)) continue;
    for (const handler of handlers) for (const name of handler.names) {
      assert.ok(!registry.has(name), name);
      registry.set(name, handler);
    }
  }
  const original = new Map(registry);
  install(registry);
  for (const [name, handler] of original) {
    assert.ok(registry.has(name));
    if (!replacements.some(entry => entry.names.includes(name))) assert.equal(registry.get(name), handler);
  }
  for (const name of ['pity','map','zone','travel','target','claim','achievements','animal','lock','unlock',
    'trade','market','auction','formation','strategy','training','ranked','tournament','boss','unique','zoostats']) assert.ok(registry.has(name));
  assert.throws(() => install(registry), /zoo-alias-collision/);
});

test('Myanmar event periods and ranked constraints use the final rules', () => {
  const { bossPeriodId, schedule, selectBracket, resolveGame } = require('../utils/zoo/events');
  const { approvedPolicy, protectsRanks, tier, teamRating } = require('../utils/zoo/ranked');
  const at = new Date('2026-12-13T17:30:00.000Z');
  assert.equal(bossPeriodId('daily', at), 'daily:2026-12-14');
  assert.equal(bossPeriodId('weekly', at), 'weekly:2026-12-14');
  assert.equal(schedule(at).closesAt.toISOString(), '2026-12-19T12:15:00.000Z');
  assert.equal(approvedPolicy({ ZOO_V2_RANKED: '1' }), null);
  const flags = { ZOO_V2_ENABLED: '1', ZOO_V2_FINAL: '1', ZOO_V2_RANKED: '1' };
  assert.throws(() => approvedPolicy(flags), /ranked-season-midnight-required/);
  assert.throws(() => approvedPolicy({ ...flags, ZOO_V2_RANKED_POLICY: '{"seasonStart":"2026-12-14T00:00:00Z"}' }),
    /ranked-season-midnight-required/);
  assert.equal(approvedPolicy({ ...flags, ZOO_V2_RANKED_POLICY: '{"seasonStart":"2026-12-14"}' }).seasonStart, +at);
  const team = teamRating(['lion', 'tiger', 'elephant'], 15, 'Balanced', 1000);
  const weak = teamRating(['ant', 'beetle', 'snail'], 15, 'Balanced', 1000);
  assert.ok(protectsRanks(team, team));
  assert.equal(protectsRanks(team, weak), false);
  const roster = Array.from({ length: 17 }, (_, i) => ({ id: i, team: i === 0 ? weak : team }));
  let result = selectBracket(roster, { sizeIndex: 1, path: [1], cursors: [2, 2] }, 2);
  while (result.search) result = selectBracket(roster, result.search, 2);
  assert.deepEqual(result.selected.map(entry => entry.id), roster.slice(1).map(entry => entry.id));
  assert.deepEqual(resolveGame([team, team], 'tournament-test', '1'), resolveGame([team, team], 'tournament-test', '1'));
  assert.equal(tier(2200), 'Champion');
});

test('combat hit and direct damage arithmetic apply percentage points, caps, pressure and rounding', () => {
  const { hitChance, damagePoints } = require('../utils/zoo/battle');
  assert.equal(hitChance(95, 12), 83);
  assert.equal(hitChance(68, 60), 70);
  assert.equal(hitChance(116, 5), 100);
  assert.equal(hitChance(99, 40), 74);
  const base = { attack: 100, multiplier: 1, defense: 100, randomFactor: 1, criticalFactor: 1, round: 8 };
  assert.equal(damagePoints(base), 95);
  assert.equal(damagePoints({ ...base, criticalFactor: 1.5, round: 10 }), 171);
  assert.equal(damagePoints({ ...base, reduction: 0.9 }), 38);
  assert.equal(damagePoints({ ...base, multiplier: 0.005 }), 1);
});

test('rank aliases preserve multiword V1 filters and the battle engine keeps replay versions', () => {
  const { parseRank } = require('../utils/zoo/rules');
  assert.equal(parseRank(['Super', 'Rare']), 'SR');
  assert.equal(parseRank(['rank', 'Ultra-Epic']), 'UE');
  assert.equal(parseRank(['ant']), null);
  const side = { ids: ['dog','turkey','hedgehog'] };
  const first = simulate(side, side, { seed: 'v1-replay', version: 1 });
  assert.equal(first.version, 1);
  assert.deepEqual(first, simulate(side, side, { seed: 'v1-replay', version: 1 }));
  assert.equal(simulate(side, side, { seed: 'v1-replay' }).version, 2);
  assert.throws(() => simulate(side, side, { seed: 'v1-replay', version: 999 }), /Unsupported battle engine version/);
});

test('distinct attack buffs stack, refresh independently, expire in round order and respect the cap', () => {
  const { grantAttackBuff, attackPower } = require('../utils/zoo/battle');
  const unit = { effects: {}, used: new Set(), atk: 100 };
  grantAttackBuff(unit, 0, 3);
  grantAttackBuff(unit, 1, 3);
  near(attackPower(unit, 3), 130);
  near(attackPower(unit, 4), 130);
  unit.used.add('P9');
  near(attackPower(unit, 4), 140);
  grantAttackBuff(unit, 1, 4);
  near(attackPower(unit, 4), 140);
  near(attackPower(unit, 5), 125);
  near(attackPower(unit, 6), 110);
});

test('all twelve catalog active effects resolve in seeded combat and overlapping DOT ticks poison before burn', () => {
  const front = { ids: ['infinitedragon','snail','cricket'] };
  for (let index = 1; index <= 12; index++) {
    const code = `A${index}`;
    const bearer = catalog.active.find(animal => animal.active.code === code && !['elephant','butterfly'].includes(animal.id));
    const team = { ids: ['elephant','butterfly',bearer.id] };
    const casts = Array.from({ length: 8 }, (_, seed) =>
      simulate(team, front, { seed: `a7-remediation-${code}-${seed}`, trace: true }).events.filter(event =>
        event.type === 'active' && event.value === code && event.unit[0] === 0 && event.unit[1] === 2)).flat();
    assert.ok(casts.length > 0, `No cast for ${code}`);
    assert.ok(casts.every(event => event.energy === 0), `Energy must be spent before ${code}`);
  }

  const poisonAndBurn = { ids: ['elephant','bee','lavadragon'] };
  let sharedTarget = false;
  for (let seed = 0; seed < 16; seed++) {
    const { events } = simulate(poisonAndBurn, front, { seed: `dot-order-${seed}`, trace: true });
    for (const [index, event] of events.entries()) {
      if (event.type !== 'poison') continue;
      const burn = events.findIndex(candidate => candidate.type === 'burn' && candidate.round === event.round &&
        candidate.unit[0] === event.unit[0] && candidate.unit[1] === event.unit[1]);
      if (burn === -1) continue;
      sharedTarget = true;
      assert.ok(index < burn);
    }
  }
  assert.ok(sharedTarget, 'Fixture must observe both statuses on one unit in the same round');
});

test('verified Worm aliases conserve 717 animals across 15 synthetic entries and preserve discovery-only records', () => {
  const burmese = 'တီကောင်လေး (Common)';
  const fixtures = Array.from({ length: 13 }, (_, index) => ({ zoo: {
    [index % 2 ? burmese : 'worm']: index % 2 ? '47' : 47,
  } }));
  fixtures.push({ zoo: { worm: 46, [burmese]: '60' }, collectedAnimals: ['worm', burmese] });
  let conserved = 0;
  for (const user of fixtures) {
    const snapshot = structuredClone(user);
    const { state } = migrateUser(user);
    const count = Object.values(user.zoo).reduce((sum, n) => sum + Number(n), 0);
    assert.deepEqual(state.owned, { worm: count });
    assert.deepEqual(Object.keys(state.discoveries), ['worm']);
    assert.deepEqual(auditUser(user, state).migration.originalAnimals, { worm: count });
    assert.deepEqual(auditUser(user, state).migration.activeAnimals, { worm: count });
    assert.deepEqual(auditUser(user, state).migration.unresolvedAnimals, {});
    assert.deepEqual(user, snapshot);
    assert.deepEqual(migrateUser({ ...user, zooV2: state }), { state, changed: false });
    conserved += count;
  }
  assert.equal(fixtures.reduce((sum, user) => sum + Object.keys(user.zoo).length, 0), 15);
  assert.equal(conserved, 717);
  const discovery = migrateUser({ collectedAnimals: [burmese, 'worm'] }).state;
  assert.deepEqual(discovery.owned, {});
  assert.deepEqual(discovery.discoveries, { worm: { at: null, source: 'migration' } });
  assert.deepEqual(discovery.claimed, []);
  assert.equal(discovery.totalHunts, 0);
  const archivedDiscovery = { at: new Date('2026-01-01T00:00:00Z'), source: 'fixture' };
  const conflicting = { area: 'discovery', key: 'worm', value: { at: null, source: 'different' } };
  const repaired = migrateUser({ zooV2: { ...newState(true), quarantine: [{ area: 'discovery', key: 'worm' },
    { area: 'discovery', key: burmese, value: archivedDiscovery }, conflicting] } }).state;
  assert.deepEqual(repaired.discoveries.worm, archivedDiscovery);
  assert.deepEqual(repaired.quarantine, [conflicting]);
  const malformed = migrateUser({ collectedAnimals: [['worm']] }).state;
  assert.deepEqual(malformed.discoveries, {});
  assert.deepEqual(malformed.quarantine, [{ area: 'discovery', key: null, value: ['worm'] }]);
  for (const value of ['2e3', '+5', '5.0', 0, -1, 2 ** 53, { count: 4 }]) {
    const result = migrateUser({ zoo: { worm: value, unknown: 4 } }).state;
    assert.deepEqual(result.owned, {});
    assert.deepEqual(result.quarantine.map(row => [row.key, row.value]), [['worm', value], ['unknown', 4]]);
  }
  assert.throws(() => migrateUser({ zoo: { worm: Number.MAX_SAFE_INTEGER, [burmese]: 1 } }), RangeError);
});

test('Worm quarantine repair checks source evidence, preserves metadata and never reimports settled inventory', () => {
  const burmese = 'တီကောင်လေး (Common)';
  const snapshot = { zoo: { worm: 4, [burmese]: '7', ant: 20, unknown: 5 }, zooV2: {
    ...newState(true), owned: { ant: 2 }, totalHunts: 120, shards: 90, claimed: ['milestone-10'],
    quarantine: [{ area: 'zoo', key: 'worm', value: 4 }, { area: 'zoo', key: burmese, value: '7' },
      { area: 'discovery', key: burmese }, { area: 'discovery', key: 'worm' },
      { area: 'zoo', key: 'unknown', value: 5 }],
  } };
  const input = structuredClone(snapshot);
  const repaired = migrateUser(snapshot);
  assert.deepEqual(snapshot, input);
  assert.deepEqual(repaired.state.owned, { ant: 2, worm: 11 });
  assert.deepEqual(repaired.repairedAnimals, { worm: 11 });
  assert.deepEqual(Object.keys(repaired.state.discoveries), ['worm']);
  assert.deepEqual(repaired.state.quarantine, input.zooV2.quarantine.slice(-1));
  assert.equal(repaired.state.claimed, snapshot.zooV2.claimed);
  assert.equal(repaired.state.totalHunts, 120);
  assert.equal(repaired.state.shards, 90);
  const second = migrateUser({ ...snapshot, zooV2: repaired.state });
  assert.equal(second.changed, false);
  assert.equal(second.state, repaired.state);
  const existing = { source: 'hunt', at: new Date('2026-01-01T00:00:00Z') };
  const ambiguous = migrateUser({ ...snapshot, zooV2: { ...snapshot.zooV2, owned: { ant: 2, worm: 3 },
    discoveries: { worm: existing } } });
  assert.deepEqual(ambiguous.state.owned, { ant: 2, worm: 3 });
  assert.equal(ambiguous.state.discoveries.worm, existing);
  assert.equal(ambiguous.state.quarantine.filter(row => row.area === 'zoo').length, 3);
  assert.equal(ambiguous.unresolvedRepairs.length, 2);
  assert.ok(ambiguous.unresolvedRepairs.every(row => row.reason === 'unproven-worm-ownership'));
  assert.equal(migrateUser({ ...snapshot, zooV2: { ...snapshot.zooV2,
    owned: {}, quarantine: [{ area: 'zoo', key: 'worm', value: 8 }] } }).changed, false);
  assert.throws(() => migrateUser({ zooV2: { version: 9 } }), /Unknown Zoo schema version/);
});

test('retired combat gear archives all verified IDs with independent quantity, ownership and durability', () => {
  const maxima = { sword1: 15, shield: 20, sword: 15, shield3: 35, armor5: 75, blade4: 50, sword2: 25 };
  const user = {
    items: ['sword1', 'shield', 'sword', 'shield3', 'armor5', 'blade4', 'sword1', 'bow2', 'net', 'cage'],
    storedItems: { sword1: '2', shield: 3, sword: 4, shield3: 5, armor5: 6, blade4: 7, sword2: 8, luck2: 2 },
    itemUses: { sword1: 9, shield: 0, sword: '27', shield3: 62, armor5: { raw: 7 }, sword2: '13',
      bow2: 6, net: 4, cage: 3 },
    balance: 99, exp: 90, battleExp: 19,
  };
  const before = structuredClone(user);
  const { state } = migrateUser(user);
  assert.deepEqual(user, before);
  assert.deepEqual(Object.fromEntries(Object.entries(state.legacyEquipment).map(([id, row]) =>
    [id, row.historicalMaxUses])), maxima);
  for (const [id, raw] of Object.entries(user.storedItems)) {
    if (id === 'luck2') continue;
    assert.deepEqual(state.legacyEquipment[id].stored, { source: 'storedItems', quantity: Number(raw), raw });
    assert.equal(state.legacyEquipment[id].status, 'archived');
  }
  const gear = state.legacyEquipment;
  assert.deepEqual(gear.sword1.equipped.slots, [0, 6]);
  assert.equal(gear.sword1.equipped.durability.remaining, 9);
  assert.equal(gear.shield.equipped.durability.remaining, 0);
  assert.equal(gear.sword.equipped.durability.remaining, 27);
  assert.equal(gear.sword.equipped.durability.raw, '27');
  assert.equal(gear.shield3.equipped.durability.remaining, 62);
  assert.deepEqual(gear.blade4.equipped.durability, { status: 'missing', source: 'historical-default', remaining: 50 });
  assert.deepEqual(gear.armor5.equipped.durability, { status: 'unresolved', source: 'itemUses', raw: { raw: 7 } });
  assert.equal(gear.sword2.equipped, undefined);
  assert.deepEqual(state.quarantine, [{ area: 'itemUses', key: 'armor5', value: { raw: 7 } },
    { area: 'itemUses', key: 'sword2', value: '13' }]);
  assert.deepEqual(Object.fromEntries(Object.entries(state.equipped).map(([type, row]) => [type, row.durability])),
    { clover: 6, net: 4, crystal: 3 });
  assert.ok(Object.keys(state.equipment).every(id => Object.hasOwn(rules.equipment, id)));
  assert.deepEqual(state.owned, {});
  assert.deepEqual(state.claimed, []);
  assert.equal(state.shards, 0);
  assert.equal(auditUser(user, state).after.balance, 99);
  assert.equal(migrateUser({ ...user, zooV2: state }).changed, false);
});

test('existing equipment quarantines require matching stored or equipped source evidence', () => {
  const user = { items: ['sword1', 'shield3'], storedItems: { sword1: 3, shield3: 4 },
    itemUses: { sword1: '53', shield3: -2, sword: 10 }, zooV2: { ...newState(true),
      quarantine: [{ area: 'items', key: 'sword1', value: '53' }, { area: 'storedItems', key: 'sword1', value: 3 },
        { area: 'items', key: 'shield3', value: -2 }, { area: 'storedItems', key: 'shield3', value: 9 },
        { area: 'itemUses', key: 'sword', value: 10 }, { area: 'items', key: 'blade4' }] } };
  const original = structuredClone(user);
  const { state, changed } = migrateUser(user);
  assert.equal(changed, true);
  assert.deepEqual(user, original);
  assert.equal(state.legacyEquipment.sword1.equipped.durability.remaining, 53);
  assert.equal(state.legacyEquipment.sword1.stored.quantity, 3);
  assert.equal(state.legacyEquipment.shield3.equipped.durability.status, 'unresolved');
  assert.equal(state.legacyEquipment.shield3.stored, undefined);
  assert.equal(state.legacyEquipment.sword, undefined);
  assert.deepEqual(state.quarantine, original.zooV2.quarantine.slice(2));
  assert.equal(migrateUser({ ...user, zooV2: state }).changed, false);
});

test('team migration records two redundant slots and leaves invalid members and settled teams alone', () => {
  const burmese = 'တီကောင်လေး (Common)';
  const source = { zoo: { ant: 4, worm: 6, tiger: 2, bee: 1 },
    battleTeam: ['ant', 'ant', burmese, 'worm', 'tiger', 'bee', 'snail', 'unknown'] };
  const result = migrateUser(source).state;
  assert.deepEqual(result.team, ['ant', 'worm', 'tiger']);
  assert.deepEqual(result.owned, source.zoo);
  assert.deepEqual(result.migrationDuplicateSlots, [{ slot: 1, id: 'ant' }, { slot: 3, id: 'worm' }]);
  assert.deepEqual(result.quarantine.map(row => row.key), ['bee', 'snail', 'unknown']);
  const legacy = { ...source, zooV2: { ...newState(true), owned: { ant: 1, tiger: 2, bee: 1 },
    team: ['bee', 'ant'], locks: { ant: 1 }, quarantine: [{ area: 'battleTeam', key: 'ant' },
      { area: 'battleTeam', key: burmese }, { area: 'battleTeam', key: 'snail' }] } };
  const repaired = migrateUser(legacy).state;
  assert.equal(repaired.team, legacy.zooV2.team);
  assert.equal(repaired.locks, legacy.zooV2.locks);
  assert.equal(repaired.owned, legacy.zooV2.owned);
  assert.deepEqual(repaired.quarantine, legacy.zooV2.quarantine.slice(1));
  assert.deepEqual(repaired.migrationDuplicateSlots, [{ slot: 1, id: 'ant' }]);
  assert.equal(migrateUser({ ...legacy, zooV2: repaired }).changed, false);
});

test('BUG-MIG-001: mismatching non-Worm quarantine evidence cannot mint inventory', () => {
  const user = { zoo: { ant: 1 }, zooV2: { ...newState(true), owned: { ant: 2 },
    quarantine: [{ area: 'zoo', key: 'ant', value: '5' }] } };
  const result = migrateUser(user);
  assert.deepEqual(result.state.owned, { ant: 2 });
  assert.deepEqual(result.state.quarantine, user.zooV2.quarantine);
  assert.equal(result.changed, false);
});

test('BUG-MIG-002: duplicate non-Worm quarantine rows cannot restore ownership twice', () => {
  const user = { zoo: { ant: '5' }, zooV2: { ...newState(true),
    quarantine: [{ area: 'zoo', key: 'ant', value: '5' }, { area: 'zoo', key: 'ant', value: '5' }] } };
  const result = migrateUser(user);
  assert.deepEqual(result.state.owned, {});
  assert.deepEqual(result.state.quarantine, user.zooV2.quarantine);
  assert.equal(result.changed, false);
});

test('non-Worm repair retains missing, mismatching and duplicate raw source evidence', () => {
  const ant = original.find(animal => animal.id === 'ant');
  const row = (key, value) => ({ area: 'zoo', key, value });
  const user = { zoo: { ant: '5', [ant.name]: '2', rabbit: '7', bee: '4', tiger: 6 },
    zooV2: { ...newState(true), owned: { ant: 3 }, claimed: ['milestone-10'], totalHunts: 42,
      discoveries: { ant: { at: new Date('2026-01-01T00:00:00Z'), source: 'hunt' } },
      quarantine: [row('ant', '5'), row(ant.name, '2'), row('rabbit', '7'), row('rabbit', '8'),
        row('bee', '9'), row('tiger', '6'), row('snail', '3'), row('unknown', '1')] } };
  const snapshot = structuredClone(user);
  const result = migrateUser(user);
  assert.deepEqual(user, snapshot);
  assert.deepEqual(result.state.owned, { ant: 10 });
  assert.deepEqual(result.repairedAnimals, { ant: 7 });
  assert.deepEqual(result.state.quarantine, snapshot.zooV2.quarantine.slice(2));
  assert.equal(result.state.discoveries.ant, user.zooV2.discoveries.ant);
  assert.equal(result.state.claimed, user.zooV2.claimed);
  assert.equal(result.state.totalHunts, 42);
  assert.equal(result.unresolvedRepairs.length, 5);
  const second = migrateUser({ ...user, zooV2: result.state });
  assert.equal(second.changed, false);
  assert.equal(second.state, result.state);
});

test('generic equipment repair requires unique exact stored or equipped source evidence', () => {
  const row = (area, key, value) => ({ area, key, value });
  const quarantine = [
    row('storedItems', 'luck1', '2'), row('items', 'bow2', '6'),
    row('storedItems', 'net1', '4'), row('storedItems', 'net1', '4'),
    row('storedItems', 'x1', '5'), row('storedItems', 'x2', '3'),
    row('items', 'net2', '7'), row('items', 'net3', '8'),
    row('items', 'x3', '9'), row('items', 'x3', '9'),
    row('items', 'x4', '10'), row('itemUses', 'x5', '11'),
    row('storedItems', 'luck3', '2'), row('items', 'luck4', '12'),
    row('storedItems', 'luck5', '5'), row('items', 'luck6', '6'),
  ];
  const user = { storedItems: { luck1: '2', net1: '4', x1: '1', luck3: '2', luck5: 5 },
    items: ['bow2', 'net2', 'x3', 'x4', 'x4', 'luck4', 'luck6'],
    itemUses: { bow2: '6', net2: '1', net3: '8', x3: '9', x4: '10', x5: '11', luck4: '12', luck6: 6 },
    zooV2: { ...newState(true), equipment: { '013': { 35: 1 } },
      equipped: { clover: { code: '014', durability: 4 } }, quarantine, claimed: ['milestone-10'] } };
  const snapshot = structuredClone(user);
  const result = migrateUser(user);
  assert.deepEqual(user, snapshot);
  assert.deepEqual(result.state.equipment, { '011': { 15: 2 }, '012': { 6: 1 }, '013': { 35: 1 } });
  assert.deepEqual(result.state.equipped, user.zooV2.equipped);
  assert.deepEqual(result.state.quarantine, quarantine.slice(2));
  assert.equal(result.state.claimed, user.zooV2.claimed);
  assert.equal(result.unresolvedRepairs.length, 13);
  const second = migrateUser({ ...user, zooV2: result.state });
  assert.equal(second.changed, false);
  assert.equal(second.state, result.state);
});

test('independent historical equipment source records can repair once into the same code', () => {
  const user = { storedItems: { luck1: '2', bow: '1' }, items: ['bow1'], itemUses: { bow1: '7' },
    zooV2: { ...newState(true), quarantine: [
      { area: 'storedItems', key: 'luck1', value: '2' },
      { area: 'storedItems', key: 'bow', value: '1' },
      { area: 'items', key: 'bow1', value: '7' },
    ] } };
  const result = migrateUser(user);
  assert.deepEqual(result.state.equipment, { '011': { 15: 3, 7: 1 } });
  assert.deepEqual(result.state.quarantine, []);
  assert.equal(migrateUser({ ...user, zooV2: result.state }).changed, false);
});
