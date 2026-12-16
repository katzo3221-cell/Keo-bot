'use strict';

const { readFileSync } = require('node:fs');

const thresholds = Object.freeze({ normal: 200_000_000, elevated: 250_000_000,
  emergency: 280_000_000, peak: 300_000_000, idle: 160_000_000 });

function createMemoryGuard({ read, now = performance.now.bind(performance), onChange = () => {}, intervalMs = 250 }) {
  let state = 'normal';
  let sampledAt = -Infinity;
  return function pressure() {
    const at = now();
    if (at - sampledAt < intervalMs) return state;
    sampledAt = at;
    const bytes = read();
    const next = bytes >= thresholds.emergency || (state === 'emergency' && bytes >= 260_000_000) ? 'emergency' :
      bytes >= thresholds.elevated || (state !== 'normal' && bytes >= 230_000_000) ? 'elevated' : 'normal';
    if (next !== state) {
      state = next;
      onChange(state, bytes);
    }
    return state;
  };
}

function cgroupBytes(file) {
  try { return Number(readFileSync('/sys/fs/cgroup/' + file, 'utf8').trim()); }
  catch { return NaN; }
}

// A sized service cgroup covers subprocesses and native allocations. Processes
// outside a dedicated cgroup can still apply a local RSS precaution.
const limit = cgroupBytes('memory.max');
const serviceCgroup = limit > 0 && limit <= 512 * 1024 ** 2;
const memoryPressure = createMemoryGuard({
  read: () => (serviceCgroup && cgroupBytes('memory.current')) || process.memoryUsage.rss(),
  onChange: (state, bytes) => console.warn('[Zoo] Memory pressure', { state, bytes }),
});

module.exports = { memoryPressure, createMemoryGuard, thresholds };
