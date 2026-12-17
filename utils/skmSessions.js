const { activeGambling } = require('./gamblingState');

const byPlayer = new Map();
const byMessage = new Map();
const sending = new Set();
const registered = new WeakSet();
const MAX_EARLY_DELETIONS = 256;

class SkmSession {
  constructor(uid, token) {
    this.phase = 'playing';
    this.tokens = new Map();
    this.earlyDeletes = new Set();
    this.cancelled = new Promise(resolve => { this.signalCancel = resolve; });
    this.trackPlayer(uid, token);
  }

  trackPlayer(uid, token) {
    if (this.phase !== 'playing') {
      activeGambling.release(uid, token);
      return false;
    }
    this.tokens.set(uid, token);
    byPlayer.set(uid, this);
    return true;
  }

  releasePlayer(uid) {
    activeGambling.release(uid, this.tokens.get(uid));
    this.tokens.delete(uid);
    if (byPlayer.get(uid) === this) byPlayer.delete(uid);
  }

  beforeSend(channelId) {
    if (this.phase !== 'playing') return false;
    this.channelId = channelId;
    sending.add(this);
    return true;
  }

  rememberDeletion(id, channelId) {
    if (this.channelId && channelId && this.channelId !== channelId) return;
    if (this.earlyDeletes.has(id)) return;
    // Bound transient memory. Fail closed if an in-flight send sees a deletion flood.
    if (this.earlyDeletes.size >= MAX_EARLY_DELETIONS) {
      this.cancel();
      return;
    }
    this.earlyDeletes.add(id);
  }

  attach(message) {
    sending.delete(this);
    if (this.phase !== 'playing') return false;
    const wasDeleted = this.earlyDeletes.has(message.id);
    this.earlyDeletes.clear();
    if (wasDeleted) {
      this.cancel();
      return false;
    }
    this.message = message;
    byMessage.set(message.id, this);
    return true;
  }

  beginSettlement() {
    if (this.phase !== 'playing') return false;
    this.phase = 'settling';
    return true;
  }

  cancel() {
    if (this.phase !== 'playing') return this.phase;
    this.phase = 'cancelled';
    try {
      this.collector?.stop('cancelled');
    } finally {
      this.close();
      this.signalCancel();
    }
    return 'cancelled';
  }

  close() {
    sending.delete(this);
    this.earlyDeletes.clear();
    for (const uid of this.tokens.keys()) this.releasePlayer(uid);
    if (byMessage.get(this.message?.id) === this) byMessage.delete(this.message.id);
    this.collector = null;
    if (this.phase !== 'cancelled') this.phase = 'closed';
  }
}

function deleted(id, channelId) {
  if (!id) return;
  byMessage.get(id)?.cancel();
  for (const session of sending) session.rememberDeletion(id, channelId);
}

function registerDeletionHandlers(client) {
  if (registered.has(client)) return;
  registered.add(client);
  client.on('messageDelete', message => deleted(message.id, message.channelId || message.channel?.id));
  client.on('messageDeleteBulk', (messages, channel) => {
    for (const [id, message] of messages) deleted(id, channel?.id || message?.channelId);
  });
}

function unknownMessage(err, id) {
  if (Number(err?.code) === 10008) deleted(id);
}

function recoverPlayer(uid) {
  const session = byPlayer.get(uid);
  if (!session) return 'absent';
  const result = session.cancel();
  if (result === 'cancelled' && session.message) {
    // Best effort: never wait for Discord to release a cancelled game.
    void Promise.resolve().then(() => session.message.edit({ components: [] })).catch(() => {});
  }
  return result;
}

module.exports = { SkmSession, registerDeletionHandlers, unknownMessage, recoverPlayer };
