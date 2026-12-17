const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const state = require('../utils/gamblingState');
const { registerDeletionHandlers, recoverPlayer } = require('../utils/skmSessions');

const client = new EventEmitter();
registerDeletionHandlers(client);
let deckRanks = ['2', '3', '4', '5', '6', '7'];
let writes = 0;
let settlement = null;
const receipts = new Map();
const account = { balance: 100000, lang: 'en' };
state.createShuffledDeck = () => deckRanks.map(rank => ({ rank, suit: '♠️' }));
const User = {
  findOne: () => ({ lean: async () => account, session() { return this; } }),
  updateOne: async () => {
    writes++;
    if (settlement) await settlement;
    return { matchedCount: 1 };
  },
  db: { transaction: async cb => cb({}), db: { collection: name => ({
    findOne: async ({ _id }) => name === 'card_game_settlements' ? receipts.get(_id) || null : null,
    insertOne: async row => { assert.equal(name, 'card_game_settlements'); assert.ok(!receipts.has(row._id)); receipts.set(row._id, row); },
  }) } },
};
class Builder {
  setColor() { return this; }
  setTitle() { return this; }
  setDescription() { return this; }
  addFields() { return this; }
  addComponents() { return this; }
  setCustomId() { return this; }
  setLabel() { return this; }
  setStyle() { return this; }
}
const originalLoad = Module._load;
let command;
let blackjack;
try {
  Module._load = function (request, parent, isMain) {
    if (/\/commands\/gambling\/(shankome|blackjack)\.js$/.test(parent?.filename || '')) {
      if (request === 'discord.js') return { EmbedBuilder: Builder, ActionRowBuilder: Builder, ButtonBuilder: Builder, ButtonStyle: { Success: 1, Danger: 2, Primary: 3 }, MessageFlags: { Ephemeral: 64 } };
      if (request === '../../models/User') return { User, getUser: async () => account };
      if (request === '../../utils/authorization') return { isAuthorized: () => true, authorizationRequired: () => 'authorization' };
    }
    return originalLoad.apply(this, arguments);
  };
  [command] = require('../commands/gambling/shankome');
  [blackjack] = require('../commands/gambling/blackjack');
} finally {
  Module._load = originalLoad;
}
class Collector extends EventEmitter {
  ended = false;
  stop(reason) {
    if (this.ended) return;
    this.ended = true;
    this.emit('end', new Map(), reason);
  }
}
function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}
async function until(predicate) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail('Expected asynchronous state was not reached');
}
let seq = 0;
function fixture({ opponent = false, deleteBeforeReply = false, game = 'skm', replyGate, replyError } = {}) {
  const id = String(++seq);
  const uid = 'player-' + id;
  const oid = 'opponent-' + id;
  const collectors = [];
  const board = {
    id: 'board-' + id,
    channelId: 'channel',
    edits: 0,
    async edit() { this.edits++; },
    createMessageComponentCollector() {
      const c = new Collector();
      collectors.push(c);
      return c;
    },
  };
  const message = {
    id: 'command-' + id,
    author: { id: uid, username: uid },
    channelId: board.channelId,
    mentions: { users: { first: () => opponent ? { id: oid, username: oid } : null } },
    async reply() {
      if (replyError) throw replyError;
      if (replyGate) await replyGate.promise;
      if (deleteBeforeReply) client.emit('messageDelete', board);
      return board;
    },
  };
  function interaction(customId, actor, ack = async () => {}) {
    return { customId, user: { id: actor }, message: board, deferUpdate: ack, deferReply: ack, editReply: async () => {}, reply: async () => {}, followUp: async () => {} };
  }
  return { uid, oid, board, collectors, interaction, message, play: () => (game === 'bj' ? blackjack : command).execute(message, ['100'], account) };
}
test('deleted solo board releases dispatcher while Draw acknowledgement is pending', { timeout: 3000 }, async () => {
  writes = 0;
  // Last four cards deal 7+6 and 5+4. Avoid natural Do.
  deckRanks = ['2', '3', '4', '6', '5', '7'];
  const f = fixture();
  const game = f.play();
  await until(() => f.collectors.length === 1);
  const ack = deferred();
  let entered = false;
  f.collectors[0].emit('collect', f.interaction('skm_draw', f.uid, () => { entered = true; return ack.promise; }));
  await until(() => entered);
  client.emit('messageDelete', f.board);
  await game;
  assert.equal(state.activeGambling.has(f.uid), false);
  assert.equal(writes, 0);
  ack.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes, 0);
});

test('natural Do cannot settle when message was deleted before reply returned', { timeout: 3000 }, async () => {
  writes = 0;
  deckRanks = ['2', '3', '4', '6', '4', '5'];
  const f = fixture({ deleteBeforeReply: true });
  await f.play();
  assert.equal(writes, 0);
  assert.equal(state.activeGambling.has(f.uid), false);
});

test('normal Solo Draw settles once', { timeout: 3000 }, async () => {
  writes = 0;
  deckRanks = ['2', '3', '4', '6', '5', '7'];
  const f = fixture();
  const game = f.play();
  await until(() => f.collectors.length === 1);
  f.collectors[0].emit('collect', f.interaction('skm_draw', f.uid));
  await game;
  assert.equal(writes, 1);
  assert.equal(state.activeGambling.has(f.uid), false);
});

test('PvP bulk deletion cancels both players during pending Draw', { timeout: 3000 }, async () => {
  writes = 0;
  deckRanks = ['2', '3', '4', '6', '5', '7'];
  const f = fixture({ opponent: true });
  const game = f.play();
  await until(() => f.collectors.length === 1);
  f.collectors[0].emit('collect', f.interaction('skmpvp_accept', f.oid));
  await until(() => f.collectors.length === 2);
  assert.equal(state.activeGambling.has(f.oid), true);
  const ack = deferred();
  let entered = false;
  f.collectors[1].emit('collect', f.interaction('skmpvp_draw', f.oid, () => { entered = true; return ack.promise; }));
  await until(() => entered);
  client.emit('messageDeleteBulk', new Map([[f.board.id, f.board]]), { id: f.board.channelId });
  await game;
  assert.equal(state.activeGambling.has(f.uid), false);
  assert.equal(state.activeGambling.has(f.oid), false);
  assert.equal(writes, 0);
  ack.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes, 0);
});

test('deletion and admin recovery cannot interrupt an already claimed settlement', { timeout: 3000 }, async () => {
  writes = 0;
  deckRanks = ['2', '3', '4', '6', '4', '5'];
  const f = fixture();
  const pending = deferred();
  settlement = pending.promise;
  try {
    const game = f.play();
    await until(() => writes === 1);
    client.emit('messageDelete', f.board);
    assert.equal(recoverPlayer(f.uid), 'settling');
    assert.equal(state.activeGambling.has(f.uid), true);
    pending.resolve();
    await game;
    assert.equal(writes, 1);
    assert.equal(state.activeGambling.has(f.uid), false);
  } finally {
    pending.resolve();
    settlement = null;
  }
});


for (const kind of ['skm', 'bj']) {
  test(kind + ' pending ack times out, releases lock, never writes even on late resolution', { timeout: 3000 }, async () => {
    writes = 0;
    deckRanks = ['K', 'K', 'K', '2', '3', '4', '6', '5', '7'];
    const f = fixture({ game: kind });
    const game = f.play();
    await until(() => f.collectors.length === 1);
    const pending = deferred();
    const i = f.interaction(kind === 'bj' ? 'bj_hit' : 'skm_draw', f.uid, () => pending.promise);
    i.createdTimestamp = Date.now() - 2600;
    f.collectors[0].emit('collect', i);
    await game;
    assert.equal(writes, 0);
    assert.equal(state.activeGambling.has(f.uid), false);
    pending.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes, 0);
  });

  test(kind + ' PvP timeout with pending decision cancels both locks without settlement', { timeout: 3000 }, async () => {
    writes = 0;
    deckRanks = ['K', 'K', 'K', '2', '3', '4', '6', '5', '7'];
    const f = fixture({ game: kind, opponent: true });
    const game = f.play();
    const prefix = kind === 'bj' ? 'bjpvp' : 'skmpvp';
    await until(() => f.collectors.length === 1);
    f.collectors[0].emit('collect', f.interaction(prefix + '_accept', f.oid));
    await until(() => f.collectors.length === 2);
    const pending = deferred();
    let entered = false;
    f.collectors[1].emit('collect', f.interaction(prefix + '_stand'.replace('_stand', kind === 'bj' ? '_stand' : '_stay'), f.uid, () => { entered = true; return pending.promise; }));
    await until(() => entered);
    f.collectors[1].stop('time');
    await game;
    assert.equal(writes, 0);
    assert.equal(state.activeGambling.has(f.uid), false);
    assert.equal(state.activeGambling.has(f.oid), false);
    pending.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes, 0);
  });

  test(kind + ' PvP pending private View does not block two normal Stay/Stand decisions', { timeout: 3000 }, async () => {
    writes = 0;
    deckRanks = ['K', 'K', 'K', '2', '3', '4', '6', '5', '7'];
    const f = fixture({ game: kind, opponent: true });
    const game = f.play();
    const prefix = kind === 'bj' ? 'bjpvp' : 'skmpvp';
    await until(() => f.collectors.length === 1);
    f.collectors[0].emit('collect', f.interaction(prefix + '_accept', f.oid));
    await until(() => f.collectors.length === 2);
    const view = f.interaction(prefix + '_view', f.uid);
    const pending = deferred();
    let entered = false;
    view.reply = () => { entered = true; return pending.promise; };
    f.collectors[1].emit('collect', view);
    await until(() => entered);
    const action = prefix + (kind === 'bj' ? '_stand' : '_stay');
    f.collectors[1].emit('collect', f.interaction(action, f.uid));
    f.collectors[1].emit('collect', f.interaction(action, f.oid));
    try {
      await game;
      assert.equal(writes, 2);
      assert.equal(state.activeGambling.has(f.uid), false);
      assert.equal(state.activeGambling.has(f.oid), false);
    } finally {
      pending.resolve();
    }
  });
}

test('Blackjack normal solo Stand settles exactly once', { timeout: 3000 }, async () => {
  writes = 0;
  deckRanks = ['K', 'K', 'K', '2', '3', '4', '6', '5', '7'];
  const f = fixture({ game: 'bj' });
  const game = f.play();
  await until(() => f.collectors.length === 1);
  f.collectors[0].emit('collect', f.interaction('bj_stand', f.uid));
  await game;
  assert.equal(writes, 1);
  assert.equal(state.activeGambling.has(f.uid), false);
});

for (const kind of ['bj', 'skm']) {
  test(kind + ' Discord unknown interaction cancels without settlement', { timeout: 3000 }, async () => {
    writes = 0;
    deckRanks = ['K', 'K', 'K', '2', '3', '4', '6', '5', '7'];
    const f = fixture({ game: kind });
    const game = f.play();
    await until(() => f.collectors.length === 1);
    f.collectors[0].emit('collect', f.interaction(kind === 'bj' ? 'bj_hit' : 'skm_draw', f.uid,
      async () => { throw Object.assign(new Error('unknown interaction'), { code: 10062 }); }));
    await game;
    assert.equal(writes, 0);
    assert.equal(state.activeGambling.has(f.uid), false);
  });
}

for (const kind of ['bj', 'skm']) {
  test(kind + ' initial Discord send rejection never creates a settlement', { timeout: 3000 }, async () => {
    writes = 0;
    const f = fixture({ game: kind, replyError: Object.assign(new Error('unknown message'), { code: 10008 }) });
    await f.play();
    assert.equal(writes, 0);
    assert.equal(state.activeGambling.has(f.uid), false);
    assert.equal(f.collectors.length, 0);
  });
  test(kind + ' cancelled pending board cannot attach when the send resolves', { timeout: 3000 }, async () => {
    writes = 0;
    const gate = deferred();
    const f = fixture({ game: kind, replyGate: gate });
    const game = f.play();
    await until(() => state.activeGambling.has(f.uid));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(recoverPlayer(f.uid), 'cancelled');
    await game;
    gate.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes, 0);
    assert.equal(f.collectors.length, 0);
    assert.equal(state.activeGambling.has(f.uid), false);
  });
  test(kind + ' duplicate action and redelivered command cannot settle twice', { timeout: 3000 }, async () => {
    writes = 0;
    deckRanks = ['K', 'K', 'K', '2', '3', '4', '6', '5', '7'];
    const f = fixture({ game: kind });
    const game = f.play();
    await until(() => f.collectors.length === 1);
    const action = kind === 'bj' ? 'bj_stand' : 'skm_stay';
    f.collectors[0].emit('collect', f.interaction(action, f.uid));
    f.collectors[0].emit('collect', f.interaction(action, f.uid));
    await game;
    assert.equal(writes, 1);
    assert.equal(receipts.get('card:' + f.message.id).settled, true);
    await f.play();
    assert.equal(writes, 1);
    assert.equal(f.collectors.length, 1);
  });
}
