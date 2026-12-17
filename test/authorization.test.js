const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  ButtonInteraction,
  Client,
  ComponentType,
  InteractionResponseType,
  InteractionType,
  MessageFlags,
  MessageFlagsBitField,
} = require('discord.js');
const { User } = require('../models/User');
const { getLang } = require('../utils/i18n');
const { handleRulesInteraction, isAuthorized } = require('../utils/authorization');
const [authorizationCommand] = require('../commands/utility/authorization');
const moderation = require('../commands/admin/moderation');
const banCommand = moderation.find(command => command.names.includes('ban'));
const unlockCommand = moderation.find(command => command.names.includes('unlockgame'));

const CREATOR = '100000000000000001';
const PLAYER = '100000000000000002';
const SECOND_PLAYER = '100000000000000003';

function matches(record, filter) {
  return Object.entries(filter).every(([field, condition]) => {
    if (field === '$or') return condition.some(clause => matches(record, clause));
    const value = record[field];
    if (condition === null) return value == null;
    if (typeof condition !== 'object') return value === condition;
    return Object.entries(condition).every(([operator, operand]) => {
      switch (operator) {
        case '$exists': return Object.hasOwn(record, field) === operand;
        case '$ne': return value !== operand;
        case '$lt': return value < operand;
        case '$gte': return value >= operand;
        case '$lte': return value <= operand;
        default: throw new Error(`Unsupported MongoDB operator ${operator}`);
      }
    });
  });
}

// Run the real model and query code against an in-memory collection.
function mockCollection(t, users = []) {
  const records = new Map(users.map(user => [user.userId, structuredClone(user)]));
  const find = filter => {
    const record = records.get(filter.userId);
    return record && matches(record, filter) ? record : null;
  };
  const update = (filter, changes) => {
    const record = find(filter);
    if (!record) return null;
    for (const [field, amount] of Object.entries(changes.$inc || {})) {
      record[field] += amount;
    }
    Object.assign(record, changes.$set);
    return record;
  };

  t.mock.method(User.collection, 'findOne', async filter => {
    const record = find(filter);
    return record ? { ...record } : null;
  });
  t.mock.method(User.collection, 'insertOne', async record => {
    assert.ok(!records.has(record.userId));
    records.set(record.userId, { ...record });
    return { acknowledged: true, insertedId: record._id };
  });
  t.mock.method(User.collection, 'findOneAndUpdate', async (filter, changes, options) => {
    assert.equal(options.returnDocument, 'after');
    const record = update(filter, changes);
    return record ? { ...record } : null;
  });
  t.mock.method(User.collection, 'updateOne', async (filter, changes) => ({
    matchedCount: update(filter, changes) ? 1 : 0,
  }));
  return records;
}

function click(customId, { userId = PLAYER, ephemeral = false, message } = {}) {
  const calls = [];
  const acknowledge = (interaction, method) => {
    assert.ok(!interaction.replied && !interaction.deferred, 'interaction already acknowledged');
    calls.push(method);
  };

  return {
    calls,
    customId,
    user: { id: userId, username: 'test-player' },
    isButton: () => true,
    message: message ?? {
      flags: new MessageFlagsBitField(ephemeral ? MessageFlags.Ephemeral : 0),
      edit: () => assert.fail('source message must not be edited via channel API'),
    },
    async reply(payload) {
      acknowledge(this, 'reply');
      assert.equal(payload.flags, MessageFlags.Ephemeral);
      this.replied = true;
      this.payload = payload;
    },
    async deferReply({ flags }) {
      acknowledge(this, 'deferReply');
      assert.equal(flags, MessageFlags.Ephemeral);
      this.deferred = true;
    },
    async deferUpdate() {
      acknowledge(this, 'deferUpdate');
      assert.ok(ephemeral, 'only private source messages can be updated');
      this.deferred = true;
    },
    async editReply(payload) {
      assert.ok(this.deferred && !this.replied, 'edit requires one pending acknowledgement');
      calls.push('editReply');
      this.replied = true;
      this.payload = payload;
    },
  };
}

function buttonIds(payload) {
  return payload.components.flatMap(row => row.toJSON().components.map(button => button.custom_id));
}

test('two players use the same panel from an authorized creator with independent languages and consent', async t => {
  const creator = { userId: CREATOR, lang: 'mm', balance: 321, rulesAcceptedVersion: 1 };
  const legacyPlayer = { userId: PLAYER, lang: 'mm', balance: 725, boxes: 8 };
  const users = mockCollection(t, [creator, legacyPlayer]);
  const panel = await authorizationCommand.execute({ author: { id: CREATOR }, reply: payload => payload }, [], creator);
  const [mm, en] = buttonIds(panel);
  assert.deepEqual([mm, en], ['keo_rules:1:public:lang-mm', 'keo_rules:1:public:lang-en']);

  const english = click(en);
  const burmese = click(mm, { userId: SECOND_PLAYER, message: english.message });
  await Promise.all([handleRulesInteraction(english), handleRulesInteraction(burmese)]);

  for (const interaction of [english, burmese]) {
    assert.deepEqual(interaction.calls, ['deferReply', 'editReply']);
    assert.equal(isAuthorized(users.get(interaction.user.id)), false);
  }
  assert.match(english.payload.embeds[0].data.description, /Game Rules/);
  assert.match(burmese.payload.embeds[0].data.description, /စည်းမျဉ်းများ/);
  assert.equal(getLang(PLAYER), 'en');
  assert.equal(getLang(SECOND_PLAYER), 'mm');

  const [acceptEn] = buttonIds(english.payload);
  const [acceptMm] = buttonIds(burmese.payload);
  assert.equal(acceptEn, `keo_rules:1:${PLAYER}:accept-en`);
  assert.equal(acceptMm, `keo_rules:1:${SECOND_PLAYER}:accept-mm`);

  const accept = click(acceptEn, { ephemeral: true });
  await handleRulesInteraction(accept);
  assert.deepEqual(accept.calls, ['deferUpdate', 'editReply']);
  assert.deepEqual(accept.payload.components, []);
  assert.match(accept.payload.content, /Existing balance unchanged/);
  assert.deepEqual(users.get(PLAYER), {
    ...legacyPlayer,
    lang: 'en',
    rulesAcceptedVersion: 1,
    rulesAcceptedAt: users.get(PLAYER).rulesAcceptedAt,
  });
  assert.ok(users.get(PLAYER).rulesAcceptedAt instanceof Date);
  assert.equal(isAuthorized(users.get(SECOND_PLAYER)), false);
  assert.equal(users.get(SECOND_PLAYER).balance, 0);

  const firstPlayerAfterAccepting = structuredClone(users.get(PLAYER));
  const acceptSecond = click(acceptMm, { userId: SECOND_PLAYER, ephemeral: true });
  await handleRulesInteraction(acceptSecond);
  assert.deepEqual(acceptSecond.calls, ['deferUpdate', 'editReply']);
  assert.equal(isAuthorized(users.get(SECOND_PLAYER)), true);
  assert.equal(users.get(SECOND_PLAYER).lang, 'mm');
  assert.equal(users.get(SECOND_PLAYER).balance, 50000);
  assert.deepEqual(users.get(PLAYER), firstPlayerAfterAccepting);
  assert.deepEqual(users.get(CREATOR), creator);
  assert.deepEqual(buttonIds(panel), [mm, en]);
});

test('legacy public buttons carrying a different creator ID start the clicker’s own flow', async t => {
  const creator = { userId: CREATOR, lang: 'mm', balance: 222, starterGrantPending: true };
  const player = { userId: PLAYER, lang: 'mm', balance: 900 };
  const users = mockCollection(t, [creator, player]);

  for (const action of ['accept-en', 'decline-en', 'language']) {
    const legacy = click(`keo_rules:1:${CREATOR}:${action}`);
    await handleRulesInteraction(legacy);
    assert.deepEqual(legacy.calls, ['deferReply', 'editReply']);
    assert.deepEqual(buttonIds(legacy.payload), [
      `keo_rules:1:${PLAYER}:lang-mm`,
      `keo_rules:1:${PLAYER}:lang-en`,
    ]);
    assert.deepEqual(users.get(PLAYER), player);
  }

  const legacyLanguage = click(`keo_rules:1:${CREATOR}:lang-en`);
  await handleRulesInteraction(legacyLanguage);
  assert.equal(buttonIds(legacyLanguage.payload)[0], `keo_rules:1:${PLAYER}:accept-en`);
  assert.deepEqual(users.get(PLAYER), { ...player, lang: 'en' });

  const creatorClick = click(`keo_rules:1:${CREATOR}:accept-en`, { userId: CREATOR });
  await handleRulesInteraction(creatorClick);
  assert.deepEqual(creatorClick.calls, ['deferReply', 'editReply']);
  assert.equal(User.collection.updateOne.mock.callCount(), 0);
  assert.deepEqual(users.get(CREATOR), creator);

  const [privateAcceptId] = buttonIds(legacyLanguage.payload);
  await handleRulesInteraction(click(privateAcceptId, { ephemeral: true }));
  assert.equal(isAuthorized(users.get(PLAYER)), true);
  assert.equal(users.get(PLAYER).balance, player.balance);
  assert.deepEqual(users.get(CREATOR), creator);
});

test('private controls reject a different Discord account and decline leaves consent unset', async t => {
  const player = { userId: PLAYER, lang: 'en', balance: 40 };
  const users = mockCollection(t, [player]);
  const wrongUser = click(`keo_rules:1:${PLAYER}:accept-en`, { userId: SECOND_PLAYER, ephemeral: true });
  await handleRulesInteraction(wrongUser);
  assert.deepEqual(wrongUser.calls, ['reply']);
  assert.equal(User.collection.updateOne.mock.callCount(), 0);

  const decline = click(`keo_rules:1:${PLAYER}:decline-en`, { ephemeral: true });
  await handleRulesInteraction(decline);
  assert.deepEqual(decline.calls, ['deferUpdate', 'editReply']);
  assert.match(decline.payload.content, /must accept the rules/);
  assert.deepEqual(users.get(PLAYER), player);
  assert.equal(users.has(SECOND_PLAYER), false);
});

test('retrying concurrent private accept clicks grants the starter balance once', async t => {
  const users = mockCollection(t, []);
  const language = click('keo_rules:1:public:lang-en');
  await handleRulesInteraction(language);
  const [acceptId] = buttonIds(language.payload);
  const acceptance = Array.from({ length: 2 }, () => click(acceptId, { ephemeral: true }));
  await Promise.all(acceptance.map(handleRulesInteraction));
  assert.deepEqual(acceptance.map(i => i.calls), Array(2).fill(['deferUpdate', 'editReply']));
  const messages = acceptance.map(i => i.payload.content);
  assert.equal(messages.filter(message => /received \*\*\+50,000 coins/.test(message)).length, 1);
  assert.equal(messages.filter(message => /Already authorized/.test(message)).length, 1);
  const player = users.get(PLAYER);
  assert.equal(isAuthorized(player), true);
  assert.equal(player.balance, 50000);
  assert.equal(player.starterGrantPending, false);
  assert.ok(player.starterGrantClaimedAt instanceof Date);

  const rewardAttempts = User.collection.updateOne.mock.calls
    .map(call => call.arguments)
    .filter(([, update]) => update.$inc?.balance === 50000);
  assert.equal(rewardAttempts.length, 2);
  for (const [filter, update] of rewardAttempts) {
    assert.equal(filter.userId, PLAYER);
    assert.equal(filter.starterGrantPending, true);
    assert.equal(filter.starterGrantClaimedAt, null);
    assert.equal(update.$set.rulesAcceptedVersion, 1);
    assert.equal(update.$set.starterGrantPending, false);
    assert.ok(update.$set.starterGrantClaimedAt instanceof Date);
  }
});

test('private language changes stay on the private prompt and acceptance preserves the selected language', async t => {
  const users = mockCollection(t, [{ userId: PLAYER, lang: 'en', balance: 100 }]);
  const choose = click(`keo_rules:1:${PLAYER}:language`, { ephemeral: true });
  await handleRulesInteraction(choose);
  const [mm] = buttonIds(choose.payload);
  const select = click(mm, { ephemeral: true });
  await handleRulesInteraction(select);
  assert.deepEqual(choose.calls, ['deferUpdate', 'editReply']);
  assert.deepEqual(select.calls, ['deferUpdate', 'editReply']);
  assert.equal(buttonIds(select.payload)[0], `keo_rules:1:${PLAYER}:accept-mm`);

  // An English prompt opened before the language change can still be accepted.
  const stale = click(`keo_rules:1:${PLAYER}:accept-en`, { ephemeral: true });
  await handleRulesInteraction(stale);
  assert.equal(getLang(PLAYER), 'mm');
  assert.equal(users.get(PLAYER).lang, 'mm');
  assert.equal(users.get(PLAYER).balance, 100);

  const authorized = click('keo_rules:1:public:lang-en');
  await handleRulesInteraction(authorized);
  assert.match(authorized.payload.embeds[0].data.description, /Authorized/);
  assert.deepEqual(authorized.payload.components, []);
});

test('banned players cannot update language or accept via a previously opened prompt', async t => {
  const player = { userId: PLAYER, lang: 'mm', balance: 0, starterGrantPending: true, isBanned: true };
  const users = mockCollection(t, [player]);
  const select = click('keo_rules:1:public:lang-en');
  await handleRulesInteraction(select);
  assert.match(select.payload.content, /banned/);

  const accept = click(`keo_rules:1:${PLAYER}:accept-en`, { ephemeral: true });
  await handleRulesInteraction(accept);
  assert.match(accept.payload.content, /unavailable/);
  assert.deepEqual(users.get(PLAYER), player);
});

test('invalid rules IDs get one ephemeral reply and other component handlers keep their interactions', async t => {
  mockCollection(t);
  for (const id of [
    'keo_rules:0:public:lang-en',
    'keo_rules:1:public:accept-en',
    'keo_rules:1:public:lang-en:',
    'keo_rules:1::lang-en',
  ]) {
    const invalid = click(id);
    await handleRulesInteraction(invalid);
    assert.deepEqual(invalid.calls, ['reply']);
  }

  const unrelated = click('lang_en');
  const alreadyAcknowledged = click('keo_rules:1:public:lang-en');
  alreadyAcknowledged.deferred = true;
  await handleRulesInteraction(unrelated);
  await handleRulesInteraction(alreadyAcknowledged);
  assert.deepEqual(unrelated.calls, []);
  assert.deepEqual(alreadyAcknowledged.calls, []);
  assert.equal(User.collection.findOne.mock.callCount(), 0);
});

test('database work waits for acknowledgement and failures complete the pending reply once', async t => {
  const select = click('keo_rules:1:public:lang-en');
  let callsAtLookup;
  t.mock.method(User.collection, 'findOne', async () => {
    callsAtLookup = [...select.calls];
    throw new Error('database unavailable');
  });
  const log = t.mock.method(console, 'error', () => {});
  await handleRulesInteraction(select);
  assert.deepEqual(select.calls, ['deferReply', 'editReply']);
  assert.deepEqual(callsAtLookup, ['deferReply']);
  assert.match(select.payload.content, /could not be loaded/);
  assert.equal(log.mock.callCount(), 1);
});

test('a failed initial acknowledgement prevents any database writes', async t => {
  mockCollection(t);
  const select = click('keo_rules:1:public:lang-en');
  t.mock.method(select, 'deferReply', async () => {
    throw new Error('interaction expired');
  });
  await assert.rejects(handleRulesInteraction(select), /interaction expired/);
  assert.equal(User.collection.findOne.mock.callCount(), 0);
  assert.equal(User.collection.findOneAndUpdate.mock.callCount(), 0);
  assert.deepEqual(select.calls, []);
});

test('a failed Discord edit is propagated without a second acknowledgement or edit', async t => {
  mockCollection(t, [{ userId: PLAYER, lang: 'en', balance: 10 }]);
  const select = click('keo_rules:1:public:lang-en');
  const edit = t.mock.method(select, 'editReply', async () => {
    throw new Error('webhook expired');
  });
  await assert.rejects(handleRulesInteraction(select), /webhook expired/);
  assert.deepEqual(select.calls, ['deferReply']);
  assert.equal(edit.mock.callCount(), 1);
});

test('retrying acceptance after a failed Discord confirmation preserves the committed reward', async t => {
  const users = mockCollection(t, [{ userId: PLAYER, lang: 'en', balance: 0, starterGrantPending: true }]);
  const acceptId = `keo_rules:1:${PLAYER}:accept-en`;
  const first = click(acceptId, { ephemeral: true });
  const edit = t.mock.method(first, 'editReply', async () => {
    throw new Error('confirmation could not be delivered');
  });
  await assert.rejects(handleRulesInteraction(first), /confirmation could not be delivered/);
  assert.deepEqual(first.calls, ['deferUpdate']);
  assert.equal(edit.mock.callCount(), 1);
  const committed = structuredClone(users.get(PLAYER));
  assert.equal(isAuthorized(committed), true);
  assert.equal(committed.balance, 50000);
  assert.ok(committed.starterGrantClaimedAt instanceof Date);

  const retry = click(acceptId, { ephemeral: true });
  await handleRulesInteraction(retry);
  assert.deepEqual(retry.calls, ['deferUpdate', 'editReply']);
  assert.match(retry.payload.content, /Already authorized/);
  assert.deepEqual(users.get(PLAYER), committed);
});

test('discord.js acknowledges public and private clicks and edits each reply through its webhook', async t => {
  const users = mockCollection(t, [{ userId: PLAYER, lang: 'mm', balance: 25 }]);
  const client = new Client({ intents: [] });
  const responses = [];
  const applicationId = '100000000000000004';
  const channelId = '100000000000000005';
  const rulesMessageId = '100000000000000006';
  t.mock.method(client.rest, 'post', async (route, { body }) => {
    responses.push({ method: 'POST', route, body });
  });
  t.mock.method(client.rest, 'patch', async (route, { body }) => {
    responses.push({ method: 'PATCH', route, body });
    return {
      id: rulesMessageId,
      channel_id: channelId,
      flags: MessageFlags.Ephemeral,
      content: body.content ?? '',
      embeds: body.embeds,
      components: body.components,
    };
  });

  const publicId = '100000000000000007';
  const privateId = '100000000000000009';
  const publicToken = 'simulated-public-interaction';
  const privateToken = 'simulated-private-interaction';
  const interaction = (id, token, customId, messageId, flags) =>
    new ButtonInteraction(client, {
      id,
      application_id: applicationId,
      type: InteractionType.MessageComponent,
      token,
      authorizing_integration_owners: {},
      user: { id: PLAYER, username: 'test-player' },
      entitlements: [],
      message: { id: messageId, channel_id: channelId, flags },
      data: { component_type: ComponentType.Button, custom_id: customId },
    });
  const publicClick = interaction(publicId, publicToken, 'keo_rules:1:public:lang-en', '100000000000000008', 0);
  await handleRulesInteraction(publicClick);
  const rulesReply = responses[1].body;
  const privateClick = interaction(
    privateId,
    privateToken,
    rulesReply.components[0].components[0].custom_id,
    rulesMessageId,
    MessageFlags.Ephemeral
  );
  await handleRulesInteraction(privateClick);

  assert.deepEqual(responses.map(({ method, route }) => [method, decodeURIComponent(route)]), [
    ['POST', `/interactions/${publicId}/${publicToken}/callback`],
    ['PATCH', `/webhooks/${applicationId}/${publicToken}/messages/@original`],
    ['POST', `/interactions/${privateId}/${privateToken}/callback`],
    ['PATCH', `/webhooks/${applicationId}/${privateToken}/messages/@original`],
  ]);
  assert.equal(responses[0].body.type, InteractionResponseType.DeferredChannelMessageWithSource);
  assert.equal(responses[0].body.data.flags, MessageFlags.Ephemeral);
  assert.equal(responses[2].body.type, InteractionResponseType.DeferredMessageUpdate);
  assert.deepEqual(responses[3].body.components, []);
  assert.match(responses[3].body.content, /Authorized/);
  assert.equal(isAuthorized(users.get(PLAYER)), true);
  assert.equal(users.get(PLAYER).balance, 25);
});

test('authorization does not confer access to an owner-only command', async t => {
  mockCollection(t, [{ userId: PLAYER, lang: 'en', balance: 100 }]);
  await handleRulesInteraction(click(`keo_rules:1:${PLAYER}:accept-en`, { ephemeral: true }));
  const user = await User.findOne({ userId: PLAYER });
  assert.ok(isAuthorized(user));
  const reply = await banCommand.execute({ author: { id: PLAYER }, reply: content => content }, [], user);
  assert.match(reply, /Bot Owners only/);
  assert.match(await unlockCommand.execute({ author: { id: PLAYER }, reply: content => content }, [SECOND_PLAYER], user), /Bot Owner only/);
  assert.match(await unlockCommand.execute({ author: { id: PLAYER }, reply: content => content }, [SECOND_PLAYER], { ...user, lang: 'mm' }), /Bot Owner/);
});

test('authorization acknowledges before checking cutover maintenance and leaves the account untouched', async t => {
  mockCollection(t, [{ userId: PLAYER, lang: 'en', balance: 40 }]);
  const select = click('keo_rules:1:public:lang-en');
  let order;
  await handleRulesInteraction(select, { available: async () => {
    order = [...select.calls];
    return false;
  } });
  assert.deepEqual(order, ['deferReply']);
  assert.deepEqual(select.calls, ['deferReply', 'editReply']);
  assert.match(select.payload.content, /maintenance|ထိန်းသိမ်း/);
  assert.equal(User.collection.findOne.mock.callCount(), 0);
});

test('owner card recovery is in-memory, respects session ownership and protects claimed settlements', async t => {
  const { SkmSession } = require('../utils/skmSessions');
  const { activeGambling } = require('../utils/gamblingState');
  const previous = process.env.OWNER_ID;
  process.env.OWNER_ID = CREATOR;
  t.after(() => { if (previous === undefined) delete process.env.OWNER_ID; else process.env.OWNER_ID = previous; });
  const playing = new SkmSession(PLAYER, activeGambling.acquire(PLAYER), 'bj', 'en');
  const settling = new SkmSession(SECOND_PLAYER, activeGambling.acquire(SECOND_PLAYER), 'skm', 'en');
  settling.beginSettlement();
  t.after(() => { playing.close(); settling.close(); });
  const message = { author: { id: CREATOR }, reply: content => content };
  assert.match(await unlockCommand.execute(message, [PLAYER], 'en'), /cancelled/);
  assert.equal(activeGambling.has(PLAYER), false);
  assert.match(await unlockCommand.execute(message, [SECOND_PLAYER], 'en'), /Settlement is in progress/);
  assert.equal(activeGambling.has(SECOND_PLAYER), true);
  assert.match(await unlockCommand.execute(message, ['invalid'], 'en'), /Usage/);
});
