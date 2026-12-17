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

function protectedScope() {
  const status = readFileSync('/proc/self/status','utf8');
  const mounts = readFileSync('/proc/self/mountinfo','utf8').split('\n').filter(line =>
    line.split(' ')[4] === '/sys/fs/cgroup' && line.includes(' - cgroup2 '));
  return readFileSync('/proc/self/cgroup','utf8').trim() === '0::/' &&
    mounts.length === 1 && mounts[0].split(' ')[5].split(',').includes('ro') &&
    /^CapEff:\s+0+$/m.test(status) && /^NoNewPrivs:\s+1$/m.test(status);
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
  const initialCpuUsec = exactBytes(reader('cpu.stat').match(/^usage_usec\s+(\d+)$/m)?.[1] ?? '');
  return { initialCpuUsec, cpuUsec: initialCpuUsec, registeredChildren: 0, reapedChildren: 0, childLifecycle: [], version: 2, dedicatedAtStart: true, controllerIncluded: true, initialPeakBytes: peak,
    cpuMax: reader('cpu.max'), memoryMax: reader('memory.max') };
}

function verifyMember(pid, reader = read) {
  const members = reader('cgroup.procs').split(/\s+/).map(Number);
  assert.ok(members.includes(pid), 'Measured process is outside the dedicated cgroup');
}

// Sample an exact membership allow-list. A known child may have just exited;
// a still-live child must be in the scope. No nested groups are allowed.
function verifyScope(expected, evidence, reader = read, live = pid => {
  try { const row = readFileSync('/proc/' + pid + '/stat','utf8'); return row.slice(row.lastIndexOf(') ')+2).split(' ')[0] !== 'Z'; }
  catch (error) { if (['ENOENT','ESRCH'].includes(error.code)) return false; throw error; }
}) {
  assert.equal(reader('cgroup.type'),'domain','Cgroup type changed');
  assert.match(reader('cgroup.stat'), /^nr_descendants\s+0$/m, 'Nested cgroup detected');
  assert.ok(!/^nr_dying_descendants\s+[1-9]\d*$/m.test(reader('cgroup.stat')), 'Dying nested cgroup detected');
  assert.equal(reader('cpu.max'),evidence.cpuMax,'CPU limit changed');
  assert.equal(reader('memory.max'),evidence.memoryMax,'Memory limit changed');
  const members = reader('cgroup.procs').split(/\s+/).filter(Boolean).map(Number);
  const allowed = new Set(expected);
  assert.ok(members.every(pid => allowed.has(pid)), 'Unexpected cgroup member');
  assert.ok(members.includes(expected[0]), 'Controller left cgroup');
  for (const pid of expected.slice(1)) assert.ok(members.includes(pid) || !live(pid), 'Live child left cgroup');
  const cpu = exactBytes(reader('cpu.stat').match(/^usage_usec\s+(\d+)$/m)?.[1] ?? '');
  assert.ok(cpu >= (evidence.cpuUsec ?? 0), 'Kernel CPU counter reset');
  const counters = memoryCounters(reader);
  assert.ok(counters.peak >= (evidence.peakBytes ?? evidence.initialPeakBytes), 'Kernel peak reset');
  return { ...counters, cpuUsec: cpu };
}

function validLifecycle(e, restarts) {
  const count = v => Number.isSafeInteger(v) && v >= 0;
  if (!count(restarts) || restarts > 1 || !count(e?.registeredChildren) || !count(e?.reapedChildren) ||
      e.registeredChildren !== 3 + restarts || e.reapedChildren !== e.registeredChildren ||
      !Array.isArray(e.childLifecycle) || e.childLifecycle.length !== e.registeredChildren) return false;
  const roles = ['seed', 'bot', ...Array(restarts).fill('bot'), 'audit'];
  return e.childLifecycle.every((row,i) => row?.role === roles[i] && count(row.pid) && row.pid > 0 &&
    row.sequence === i+1 && row.reaped === true && row.exitCode === 0 && row.signal === null);
}
function validCpuPhases(report, config) {
  const e=report.kernelEvidence;
  if (!e || !Number.isSafeInteger(e.initialCpuUsec) || !Number.isSafeInteger(e.cpuUsec)) return false;
  let previous=e.initialCpuUsec;
  for(const name of ['fixture','cold','idle','normal','sustained','burst','drain',...(config.faults?['faults']:[]),'shutdown','audit']){
    const p=report.phases?.[name];
    if(!p || !Number.isSafeInteger(p.cpuStartUsec) || !Number.isSafeInteger(p.cpuEndUsec) ||
       p.cpuStartUsec<previous || p.cpuEndUsec<p.cpuStartUsec || p.cpuEndUsec>e.cpuUsec ||
       !Number.isFinite(p.seconds) || p.seconds<=0 || !Number.isFinite(p.serviceVcpu) ||
       Math.abs(p.serviceVcpu-(p.cpuEndUsec-p.cpuStartUsec)/(p.seconds*1e6))>1e-6) return false;
    previous=p.cpuEndUsec;
  }
  return true;
}
function hasExactPeak(report, config) {
  const e = report.kernelEvidence;
  return config.kernel === true && report.kernelEnforced === true && ['kernel','hosted'].includes(report.mode) &&
    e?.version === 2 && e.dedicatedAtStart === true && e.controllerIncluded === true &&
    e.childrenVerified === true && e.complete === true && e.isolationProtected === true && e.scopeChecks >= 1 &&
    Number.isSafeInteger(e.scopeChecks) && e.finalScopeVerified === true &&
    e.cpuMax === report.kernelCpu && e.memoryMax === String(report.kernelMemoryBytes) &&
    Number.isSafeInteger(e.initialCpuUsec) && e.initialCpuUsec >= 0 && Number.isSafeInteger(e.cpuUsec) &&
    e.cpuUsec > e.initialCpuUsec && validLifecycle(e, report.controlledRestarts) && validCpuPhases(report, config) &&
    Number.isFinite(e.maxScopeGapMs) && e.maxScopeGapMs >= 0 && e.maxScopeGapMs <= 2000 &&
    Number.isSafeInteger(e.initialPeakBytes) &&
    e.initialPeakBytes > 0 && Number.isSafeInteger(e.peakBytes) && e.peakBytes >= e.initialPeakBytes &&
    Number.isSafeInteger(report.peakBytes) && report.peakBytes === e.peakBytes &&
    report.kernelMemoryBytes === 512 * 1024 ** 2 &&
    /^\d+\s+\d+$/.test(report.kernelCpu ?? '') &&
    (() => { const [q,p] = report.kernelCpu.split(/\s+/).map(Number); return q/p === .15; })();
}

module.exports = { exactBytes, memoryCounters, validateDedicatedScope, verifyMember, verifyScope, protectedScope, hasExactPeak, validLifecycle, validCpuPhases };
