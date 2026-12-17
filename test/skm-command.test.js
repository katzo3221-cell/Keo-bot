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
const account = { balance: 100000, lang: 'en' };
state.createShuffledDeck = () => deckRanks.map(rank => ({ rank, suit: '♠️' }));
const User = {
  findOne: () => ({ lean: async () => account }),
  updateOne: async () => {
    writes++;
    if (settlement) await settlement;
    return { matchedCount: 1 };
  },
  db: { transaction: async cb => cb({}) },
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
try {
  Module._load = function (request, parent, isMain) {
    if (parent?.filename.endsWith('/commands/gambling/shankome.js')) {
      if (request === 'discord.js') return { EmbedBuilder: Builder, ActionRowBuilder: Builder, ButtonBuilder: Builder, ButtonStyle: { Success: 1, Danger: 2, Primary: 3 }, MessageFlags: { Ephemeral: 64 } };
      if (request === '../../models/User') return { User, getUser: async () => account };
      if (request === '../../utils/authorization') return { isAuthorized: () => true, authorizationRequired: () => 'authorization' };
    }
    return originalLoad.apply(this, arguments);
  };
  [command] = require('../commands/gambling/shankome');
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
function fixture({ opponent = false, deleteBeforeReply = false } = {}) {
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
    author: { id: uid, username: uid },
    channelId: board.channelId,
    mentions: { users: { first: () => opponent ? { id: oid, username: oid } : null } },
    async reply() {
      if (deleteBeforeReply) client.emit('messageDelete', board);
      return board;
    },
  };
  function interaction(customId, actor, ack = async () => {}) {
    return { customId, user: { id: actor }, message: board, deferUpdate: ack, deferReply: ack, editReply: async () => {}, reply: async () => {}, followUp: async () => {} };
  }
  return { uid, oid, board, collectors, interaction, play: () => command.execute(message, ['100'], account) };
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
