'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const read = name => readFileSync('/sys/fs/cgroup/' + name, 'utf8').trim();

function exactBytes(value) {
  assert.match(value, /^\d+$/, 'Missing or invalid kernel memory counter');
  const number = Number(value);
  assert.ok(Number.isSafeInteger(number) && number >= 0, 'Invalid kernel memory counter');
  return number;
}

function memoryCounters(reader = read) {
  const current = exactBytes(reader('memory.current'));
  const peak = exactBytes(reader('memory.peak'));
  assert.ok(peak > 0, 'Kernel peak evidence unavailable');
  assert.ok(peak >= current, 'Kernel peak counter inconsistent or reset');
  return { current, peak };
}

function validateDedicatedScope(reader = read, pid = process.pid) {
  assert.equal(reader('cgroup.type'), 'domain', 'Dedicated cgroup v2 domain required');
  const pids = reader('cgroup.procs').split(/\s+/).filter(Boolean).map(Number);
  assert.deepEqual(pids, [pid], 'Dedicated cgroup must initially contain only the controller');
  assert.match(reader('cgroup.stat'), /^nr_descendants\s+0$/m, 'Dedicated cgroup must have no nested cgroups initially');
  const [quota, period] = reader('cpu.max').split(/\s+/).map(Number);
  assert.ok(Number.isSafeInteger(quota) && Number.isSafeInteger(period) && period > 0 && quota / period === .15,
    'Exact 0.15 vCPU cgroup required');
  assert.equal(exactBytes(reader('memory.max')), 512 * 1024 ** 2, 'Exact 512 MiB cgroup required');
  const { peak } = memoryCounters(reader);
  return { version: 2, dedicatedAtStart: true, controllerIncluded: true, initialPeakBytes: peak };
}

function verifyMember(pid, reader = read) {
  const members = reader('cgroup.procs').split(/\s+/).map(Number);
  assert.ok(members.includes(pid), 'Measured process is outside the dedicated cgroup');
}

function hasExactPeak(report, config) {
  const e = report.kernelEvidence;
  return config.kernel === true && report.kernelEnforced === true && ['kernel','hosted'].includes(report.mode) &&
    e?.version === 2 && e.dedicatedAtStart === true && e.controllerIncluded === true &&
    e.childrenVerified === true && e.complete === true && Number.isSafeInteger(e.initialPeakBytes) &&
    e.initialPeakBytes > 0 && Number.isSafeInteger(e.peakBytes) && e.peakBytes >= e.initialPeakBytes &&
    Number.isSafeInteger(report.peakBytes) && report.peakBytes === e.peakBytes &&
    report.kernelMemoryBytes === 512 * 1024 ** 2 &&
    /^\d+\s+\d+$/.test(report.kernelCpu ?? '') &&
    (() => { const [q,p] = report.kernelCpu.split(/\s+/).map(Number); return q/p === .15; })();
}

module.exports = { exactBytes, memoryCounters, validateDedicatedScope, verifyMember, hasExactPeak };
