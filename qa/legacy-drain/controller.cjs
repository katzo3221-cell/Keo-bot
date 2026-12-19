'use strict';

// QA prototype only. Not imported by index.js; not a production drain witness.
// Every writer must be explicitly registered before its first asynchronous step.
// A lease stays live through settlement reconciliation, including any children.
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

function createDrainController({ id = randomUUID(), clock = Date.now } = {}) {
  const pending = new Map();
  const kinds = new Set(['command', 'interaction', 'game', 'settlement', 'background', 'database']);
  let phase = 'open', sequence = 0, failures = 0;
  let closedAt = null;
  function snapshot() {
    const counts = Object.fromEntries([...kinds].map(k => [k, 0]));
    for (const item of pending.values()) counts[item.kind]++;
    return { id, phase, closedAt, pending: pending.size, counts, failures };
  }
  function lease(kind, parent = null) {
    if (!kinds.has(kind)) throw new TypeError('unknown-writer-kind');
    // Only an existing live lease may register continuation work after closure.
    if (parent === null ? phase !== 'open' : !pending.has(parent)) return null;
    const key = ++sequence;
    pending.set(key, { kind, parent, done: false });
    function releaseIfDone(token) {
      const row = pending.get(token);
      if (!row || !row.done || [...pending.values()].some(r => r.parent === token)) return;
      pending.delete(token);
      if (row.parent !== null) releaseIfDone(row.parent);
    }
    return Object.freeze({
      child(nextKind) {
        if (pending.get(key)?.done !== false) return null;
        return lease(nextKind, key);
      },
      finish({ uncertain = false } = {}) {
        const row = pending.get(key);
        if (!row || row.done) return false;
        row.done = true;
        if (uncertain) failures++;
        releaseIfDone(key);
        return true;
      }
    });
  }
  return Object.freeze({
    admit: kind => lease(kind),
    closeAdmission() {
      if (phase === 'open') { phase = 'closing'; closedAt = clock(); }
      return snapshot();
    },
    snapshot,
    recordUncertainty() { failures++; if (phase === 'drained') phase = 'closing'; },
    async waitForDrain({ timeoutMs = 30000, pollMs = 20, signal } = {}) {
      if (phase === 'open') throw new Error('admission-not-closed');
      if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || !Number.isFinite(pollMs) || pollMs <= 0)
        throw new RangeError('invalid-drain-timeout');
      // Monotonic time, independent of wall clock changes.
      const deadline = performance.now() + timeoutMs;
      while (pending.size > 0 && performance.now() < deadline && !signal?.aborted)
        await delay(Math.min(pollMs, Math.max(0, deadline-performance.now())));
      const reason = signal?.aborted ? 'aborted' : failures ? 'uncertain-operation' : pending.size ? 'pending-operations' : null;
      if (!reason) phase = 'drained';
      return { ...snapshot(), ok: reason === null, reason };
    }
  });
}
module.exports = { createDrainController };
