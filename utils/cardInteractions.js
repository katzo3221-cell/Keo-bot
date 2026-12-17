const { L } = require('./i18n');
const { unknownMessage } = require('./skmSessions');

const ACK_MS = 2400;
const DELIVERY_MS = 5000;
const ACTION_MS = 10000;
const FLAGS = 64;

function deadline(operation, ms, stage) {
  let timer;
  const request = Promise.resolve().then(operation);
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error('Card request deadline exceeded');
      err.code = 'CARD_REQUEST_TIMEOUT';
      err.stage = stage;
      reject(err);
    }, Math.max(1, ms));
  });
  return Promise.race([request, timeout]).finally(() => clearTimeout(timer));
}

function ackBudget(i) {
  const age = Number.isFinite(i.createdTimestamp)
    ? Math.max(0, Date.now() - i.createdTimestamp) : 0;
  return Math.max(1, Math.min(ACK_MS, 2700 - age));
}

function diagnostic(session, stage, err, i, started) {
  console.warn('[CARD]', {
    game: session?.kind || 'card', stage, code: err?.code || err?.name || 'unknown',
    action: i?.customId, elapsedMs: started === undefined ? undefined : Date.now() - started,
  });
}

async function acknowledge(i, privateResponse = false) {
  if (i.deferred || i.replied) return true;
  const started = Date.now();
  try {
    await deadline(() => privateResponse ? i.deferReply({ flags: FLAGS }) : i.deferUpdate(), ackBudget(i), 'ack');
    console.info('[CARD] ack', { action: i.customId, elapsedMs: Date.now() - started });
    return true;
  } catch (err) {
    unknownMessage(err, i.message?.id);
    diagnostic(null, 'ack', err, i, started);
    throw err;
  }
}

async function privateReply(i, content) {
  const started = Date.now();
  try {
    const acknowledged = i.deferred || i.replied;
    await deadline(() => acknowledged ? i.followUp({ content, flags: FLAGS }) : i.reply({ content, flags: FLAGS }), acknowledged ? DELIVERY_MS : ackBudget(i), 'private-reply');
    return true;
  } catch (err) {
    diagnostic(null, 'private-reply', err, i, started);
    return false;
  }
}

function editPrivate(i, content) {
  return deadline(() => i.editReply({ content }), DELIVERY_MS, 'private-edit');
}

function editBoard(msg, payload) {
  return deadline(() => msg.edit(payload), DELIVERY_MS, 'board-edit');
}

// Initial sends also need a deadline. A late reply must never attach a
// playable board after cancellation; its initial components are empty.
async function sendBoard(session, message, payload) {
  if (!session.beforeSend(message.channelId || message.channel?.id)) return null;
  try {
    const board = await deadline(async () => {
      const sent = await message.reply(payload);
      if (session.phase !== 'playing') {
        void editBoard(sent, { content: session.lang === 'en' ? 'Game cancelled.' : 'ပွဲပျက်ပြယ်သွားပါပြီ။',
          embeds: [], components: [] }).catch(() => {});
      }
      return sent;
    }, DELIVERY_MS, 'board-send');
    return session.attach(board) ? board : null;
  } catch (error) {
    diagnostic(session, 'board-send', error);
    session.cancel('send_failure');
    return null;
  }
}

async function collectRound(session, msg, timeout, allowedUsers, actions, handler, payload) {
  if (session.phase !== 'playing') return 'cancelled';
  const collector = msg.createMessageComponentCollector({ time: timeout });
  session.collector = collector;
  const busy = new Set();
  const viewing = new Set();
  const pending = new Set();
  const isPvp = actions.includes('skmpvp_draw') || actions.includes('bjpvp_hit');
  const terminal = new Set(['accepted', 'rejected', 'draw', 'stay', 'stand', 'bust', 'finished']);
  let closing = false;
  let timer;
  const completed = new Promise(resolve => {
    collector.on('end', (_, reason) => {
      closing = true;
      clearTimeout(timer);
      if (session.collector === collector) session.collector = null;
      // A normal idle timeout retains auto-stand rules. A pending decision
      // at timeout is ambiguous: cancel without settlement.
      if (['messageDelete', 'channelDelete', 'guildDelete', 'threadDelete', 'error'].includes(reason) ||
          (reason === 'time' && busy.size)) session.cancel(reason);
      if (session.phase !== 'playing') { resolve('cancelled'); return; }
      void Promise.allSettled([...pending]).then(() => {
        console.info('[CARD] round ended', { game: session.kind, reason });
        resolve(session.phase === 'playing' ? reason : 'cancelled');
      });
    });
  });
  timer = setTimeout(() => { if (!collector.ended) collector.stop('time'); }, timeout + 100);
  collector.on('collect', i => {
    const uid = i.user.id;
    const view = i.customId === 'skmpvp_view' || i.customId === 'bjpvp_view';
    const key = isPvp ? uid : 'shared';
    const refuse = text => { void privateReply(i, text); };
    if (!allowedUsers.includes(uid) || !actions.includes(i.customId)) {
      refuse(L(uid, '❌ သင့်ပွဲမဟုတ်ပါ။', '❌ Invalid game action.')); return;
    }
    if (session.phase !== 'playing' || closing || collector.ended) {
      refuse(L(uid, '⏳ ပွဲပြီးဆုံးပါပြီ။', '⏳ Game ended.')); return;
    }
    if (view ? viewing.has(uid) : busy.has(key)) {
      refuse(L(uid, '⏳ လုပ်ဆောင်နေဆဲပါ။', '⏳ Processing your action.')); return;
    }
    if (view) viewing.add(uid); else busy.add(key);
    const started = Date.now();
    const task = deadline(async () => {
      if (session.phase !== 'playing' || collector.ended) return;
      return handler(i, collector);
    }, ACTION_MS, 'action').then(reason => {
      if (typeof reason === 'string' && terminal.has(reason) &&
          session.phase === 'playing' && !collector.ended && !closing) {
        closing = true;
        collector.stop(reason);
      }
    }).catch(err => {
      unknownMessage(err, msg.id);
      diagnostic(session, 'action', err, i, started);
      // No second acknowledgement after an ambiguous first acknowledgement.
      if (!view && session.phase === 'playing') session.cancel('action_failure');
    }).finally(() => {
      if (view) viewing.delete(uid); else busy.delete(key);
      pending.delete(task);
    });
    if (!view) pending.add(task);
  });
  try {
    await editBoard(msg, payload);
  } catch (err) {
    unknownMessage(err, msg.id);
    diagnostic(session, 'enable-buttons', err);
    session.cancel('enable_failure');
  }
  return completed;
}
module.exports = { deadline, ACK_MS, DELIVERY_MS, acknowledge, privateReply, editPrivate, editBoard, sendBoard, collectRound, diagnostic };
