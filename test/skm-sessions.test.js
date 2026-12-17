const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { activeGambling } = require('../utils/gamblingState');
const { SkmSession, registerDeletionHandlers, unknownMessage, recoverPlayer, cancelPlaying } = require('../utils/skmSessions');

const client = new EventEmitter();
registerDeletionHandlers(client);
registerDeletionHandlers(client);
let seq = 0;
function setup() {
  const id = String(++seq);
  const uid = 'player-' + id;
  const session = new SkmSession(uid, activeGambling.acquire(uid));
  const message = { id, channelId: 'channel', edit: async () => {} };
  return { uid, session, message };
}

test('register once, cancel solo, signal dispatcher', async () => {
  assert.equal(client.listenerCount('messageDelete'), 1);
  const { uid, session, message } = setup();
  session.attach(message);
  client.emit('messageDelete', message);
  await session.cancelled;
  assert.equal(session.phase, 'cancelled');
  assert.equal(activeGambling.has(uid), false);
  assert.equal(session.beginSettlement(), false);
});

test('early deletion before reply returns prevents attachment and settlement', () => {
  const { uid, session, message } = setup();
  session.beforeSend(message.channelId);
  client.emit('messageDelete', message);
  assert.equal(session.attach(message), false);
  assert.equal(session.beginSettlement(), false);
  assert.equal(activeGambling.has(uid), false);
});

test('bulk early deletion and unrelated channel events', () => {
  const { uid, session, message } = setup();
  session.beforeSend(message.channelId);
  client.emit('messageDelete', { ...message, channelId: 'unrelated' });
  assert.equal(session.attach(message), true);
  client.emit('messageDeleteBulk', new Map([[message.id, message]]), { id: message.channelId });
  assert.equal(activeGambling.has(uid), false);
});

test('PvP recovery releases both owned tokens and only those tokens', () => {
  const { uid, session, message } = setup();
  const other = uid + '-other';
  const unrelated = uid + '-unrelated';
  session.trackPlayer(other, activeGambling.acquire(other));
  const unrelatedToken = activeGambling.acquire(unrelated);
  session.attach(message);
  assert.equal(recoverPlayer(other), 'cancelled');
  assert.equal(recoverPlayer(uid), 'absent');
  assert.equal(activeGambling.has(uid), false);
  assert.equal(activeGambling.has(other), false);
  assert.equal(activeGambling.has(unrelated), true);
  activeGambling.release(unrelated, unrelatedToken);
});

test('10008 cancels but unrelated errors do not', () => {
  const { uid, session, message } = setup();
  session.attach(message);
  unknownMessage({ code: 10062 }, message.id);
  assert.equal(activeGambling.has(uid), true);
  unknownMessage({ code: 10008 }, message.id);
  assert.equal(activeGambling.has(uid), false);
});

test('settlement cannot be cancelled or unlocked once claimed', () => {
  const { uid, session, message } = setup();
  session.attach(message);
  assert.equal(session.beginSettlement(), true);
  assert.equal(session.beginSettlement(), false);
  client.emit('messageDelete', message);
  assert.equal(recoverPlayer(uid), 'settling');
  assert.equal(activeGambling.has(uid), true);
  session.close();
  assert.equal(activeGambling.has(uid), false);
});

test('stale callbacks cannot unlock a newer game or attach a late message', () => {
  const { uid, session, message } = setup();
  session.beforeSend(message.channelId);
  assert.equal(recoverPlayer(uid), 'cancelled');
  const token = activeGambling.acquire(uid);
  const next = new SkmSession(uid, token);
  assert.equal(session.attach(message), false);
  session.close();
  session.releasePlayer(uid);
  assert.equal(activeGambling.has(uid), true);
  next.close();
});

test('deletion flood is bounded and fails closed', () => {
  const { uid, session, message } = setup();
  session.beforeSend(message.channelId);
  for (let i = 0; i < 257; i++) client.emit('messageDelete', { id: 'flood-' + i, channelId: message.channelId });
  assert.equal(session.phase, 'cancelled');
  assert.equal(activeGambling.has(uid), false);
  assert.equal(session.attach(message), false);
});

test('shutdown cancels only playing sessions and leaves in-flight settlement locks intact', async () => {
  const playing = setup(), settling = setup();
  settling.session.beginSettlement();
  cancelPlaying();
  await playing.session.cancelled;
  assert.equal(activeGambling.has(playing.uid), false);
  assert.equal(activeGambling.has(settling.uid), true);
  assert.equal(settling.session.phase, 'settling');
  settling.session.close();
});
