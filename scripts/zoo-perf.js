'use strict';

const assert = require('node:assert/strict');
const { execFileSync, fork } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { createHistogram } = require('node:perf_hooks');
const { setTimeout: wait } = require('node:timers/promises');
const { parseArgs } = require('node:util');
const { targetFor } = require('./test-support/zoo-perf-target.cjs');
const { thresholds } = require('../utils/zoo/memory');
const { botRuntime } = require('./test-support/zoo-runtime-options.cjs');
const { memoryCounters, validateDedicatedScope, verifyMember, verifyScope, protectedScope, hasExactPeak } = require('./test-support/zoo-kernel-evidence.cjs');
const { acceptance } = require('./test-support/zoo-acceptance.cjs');

const support = join(__dirname, 'test-support');
const root = resolve(__dirname, '..');
const allocation = 0.15;
const sampleMs = 20;
const descendantsAvailable = existsSync(`/proc/${process.pid}/task/${process.pid}/children`);
const defaults = { idle: 300, normal: 600, sustained: 1800, drain: 600 };
const commands = {
  hunt: [35, ['khunt'], 'hunt'],
  zoo: [15, ['kzoo', 'kcollection']],
  gear: [10, ['kinv', 'kequip 011']],
  account: [10, ['kbal', 'kprofile']],
  battle: [20, ['kbattle solo easy'], 'battle-pve'],
  animal: [5, ['kanimal ant']],
  team: [5, ['kteam', 'kformation', 'kteam set ant bee snail']],
};
const roster = index => `910000000000${String(index).padStart(7, '0')}`;
const ledgerKind = content => /^kequip /.test(content) ? 'equip' : /^kteam set /.test(content) ? 'battle-team' : undefined;
const round = number => Math.round(number * 100) / 100;

function readCgroup(key) {
  try { return readFileSync('/sys/fs/cgroup/' + key, 'utf8').trim(); }
  catch { return ''; }
}
function options(argv) {
  const names = ['mode', 'database', 'seed', 'out', 'app', 'rate', 'normal-rate', 'weights', 'idle', 'normal', 'sustained', 'drain', 'players', 'memory-experiment'];
  const { values } = parseArgs({ args: argv, options: {
    ...Object.fromEntries(names.map(name => [name, { type: 'string' }])),
    faults: { type: 'boolean' }, 'retain-local': { type: 'boolean' }, profile: { type: 'boolean' }, 'memory-detail': { type: 'boolean' },
  } });
  const mode = values.mode ?? 'budget';
  const database = values.database ?? (mode === 'hosted' ? undefined : 'zoo_perf_' + randomBytes(6).toString('hex'));
  const target = targetFor({ mode, database,
    ...(mode === 'hosted' && { host: process.env.KEO_PERF_HOST, replica: process.env.KEO_PERF_REPLICA,
      secret: process.env.KEO_PERF_ATLAS_URI, consent: process.env.KEO_PERF_CONFIRM }) });
  const app = realpathSync(values.app ?? root);
  assert.ok(mode !== 'hosted' || (app === root && !values.faults), 'Hosted runs use reviewed source and no disruptive fault injection');
  assert.ok(!values.profile || (mode === 'local' && phasesForProfile(values.sustained)),
    'CPU profiling requires local mode and an explicit sustained phase of at most 120 seconds');
  const phases = Object.fromEntries(Object.entries(defaults).map(([name, seconds]) => [name, Number(values[name] ?? seconds)]));
  assert.ok(Object.values(phases).every(seconds => Number.isInteger(seconds) && seconds >= 1 && seconds <= 1800),
    'Phase durations must be 1–1800 seconds');
  const memoryExperiment = values['memory-experiment'];
  if (memoryExperiment !== undefined) {
    assert.ok(mode === 'local' && Object.values(phases).every(seconds => seconds <= 60) &&
      !values.profile && !values.faults && !values['retain-local'] &&
      ['control','pool4','arena2','young2','controller-small','stat-legacy','stat-compact','release-cache','release-cache-gc','controller-jitless','mapping-profile'].includes(memoryExperiment),
      'Memory experiments require a short disposable local diagnostic run');
  }
  assert.ok(!values['memory-detail'] || (mode === 'local' && memoryExperiment === 'mapping-profile'),
    'Detailed memory profiles are diagnostic-only');
  const rate = Number(values.rate ?? 4.5);
  const normalRate = Number(values['normal-rate'] ?? 0.5);
  assert.ok(rate >= 0.1 && rate <= 10 && normalRate >= 0.1 && normalRate <= 5, 'Invalid throughput');
  const players = Number(values.players ?? 192);
  assert.ok(Number.isInteger(players) && players >= 32 && players <= 512, 'Invalid synthetic player count');
  const weights = values.weights ? JSON.parse(values.weights) : Object.fromEntries(Object.entries(commands).map(([k, [w]]) => [k, w]));
  assert.ok(Object.keys(weights).length === Object.keys(commands).length &&
    Object.keys(commands).every(key => Number.isFinite(weights[key]) && weights[key] >= 0) &&
    Object.values(weights).reduce((sum, weight) => sum + weight, 0) === 100, 'Workload weights must add to 100');
  const cpu = readCgroup('cpu.max');
  const memory = Number(readCgroup('memory.max'));
  const [quota, period] = cpu.split(' ').map(Number);
  const kernel = ['kernel', 'hosted'].includes(mode);
  if (kernel) assert.ok(protectedScope(), 'Private read-only cgroup without capabilities and with no-new-privileges required');
  const kernelEvidence = kernel ? { ...validateDedicatedScope(), isolationProtected: true } : undefined;
  const port = Number(process.env.PORT ?? 10000);
  if (mode === 'hosted') assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535, 'Invalid Render health port');
  return { target, app, phases, rate, normalRate, players, weights, kernel, cpu, port, memory: memory || null, memoryExperiment, kernelEvidence, memoryDetail: values['memory-detail'],
    seed: values.seed ?? 'keo-zoo-perf-v1', out: resolve(values.out ?? join('/tmp', database)),
    faults: values.faults, profile: values.profile, drop: mode !== 'hosted' && !values['retain-local'] };
}

function phasesForProfile(value) {
  return Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 120;
}

function random(seed) {
  let state = createHash('sha256').update(seed).digest().readUInt32LE();
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function closeProcessFiles(files) {
  for (const fd of Object.values(files ?? {})) closeSync(fd);
}

function openProcessFiles(pid) {
  const files = {};
  try {
    files.stat = openSync(`/proc/${pid}/stat`, 'r');
    if (descendantsAvailable) files.children = openSync(`/proc/${pid}/task/${pid}/children`, 'r');
    return files;
  } catch (error) {
    closeProcessFiles(files);
    if (!['ENOENT', 'ESRCH'].includes(error.code)) throw error;
  }
}

// /proc/stat's comm field can contain spaces and closing parentheses.
function parseProcStat(buffer, size, pageBytes, tickMs) {
  let i = size - 1;
  while (i >= 0 && buffer[i] !== 41) i--;
  if (i < 0) return { cpu: 0, rss: 0 };
  i += 2; // field 3, process state
  let field = 3, user = 0, system = 0;
  while (i < size && field <= 24) {
    while (buffer[i] === 32) i++;
    const start = i;
    while (i < size && buffer[i] !== 32 && buffer[i] !== 10) i++;
    if (field === 14 || field === 15 || field === 24) {
      let n = 0, sign = 1, j = start;
      if (buffer[j] === 45) { sign = -1; j++; }
      if (j >= i) return { cpu: 0, rss: 0 };
      for (; j < i; j++) {
        const digit = buffer[j] - 48;
        if (digit < 0 || digit > 9) return { cpu: 0, rss: 0 };
        n = n * 10 + digit;
      }
      n *= sign;
      if (field === 14) user = n;
      else if (field === 15) system = n;
      else return { cpu: (user + system) * tickMs, rss: Math.max(0,n) * pageBytes };
    }
    if (i === start) return { cpu: 0, rss: 0 };
    field++;
  }
  return { cpu: 0, rss: 0 };
}

function processGroup(pid, { pageBytes, tickMs, buffer, compact }, files, includeChildren = true) {
  if (!pid) return { cpu: 0, rss: 0 };
  try {
    let group;
    if (compact) {
      const bytes = files?.stat === undefined ? readFileSync(`/proc/${pid}/stat`) : buffer;
      const size = files?.stat === undefined ? bytes.length : readSync(files.stat, buffer, 0, buffer.length, 0);
      group = parseProcStat(bytes,size,pageBytes,tickMs);
    } else {
      const stat = files?.stat === undefined ? readFileSync(`/proc/${pid}/stat`, 'utf8') :
        buffer.toString('utf8', 0, readSync(files.stat, buffer, 0, buffer.length, 0));
      const entries = stat.slice(stat.lastIndexOf(') ') + 2).split(' ', 22);
      if (entries.length < 22) return { cpu: 0, rss: 0 };
      group = { cpu: (Number(entries[11]) + Number(entries[12])) * tickMs,
        rss: Math.max(0, Number(entries[21])) * pageBytes };
    }
    if (!includeChildren || !descendantsAvailable) return group;
    const size = files?.children === undefined ? buffer.length : readSync(files.children, buffer, 0, buffer.length, 0);
    if (!size) return group;
    const children = size === buffer.length ? readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8') :
      buffer.toString('utf8', 0, size);
    for (const child of children.trim().split(/\s+/).filter(Boolean)) {
      const item = processGroup(child, { pageBytes, tickMs, buffer, compact });
      group.cpu += item.cpu;
      group.rss += item.rss;
    }
    return group;
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error;
    return { cpu: 0, rss: 0 };
  }
}

function monitoring(config, report, abort, pressureUpdate) {
  const getconf = key => Number(execFileSync('getconf', [key], { encoding: 'utf8' }).trim());
  const units = { pageBytes: getconf('PAGESIZE'), tickMs: 1000 / getconf('CLK_TCK'), buffer: Buffer.alloc(4096), compact: config.memoryExperiment === 'stat-compact' };
  assert.ok(units.pageBytes > 0 && units.tickMs > 0, 'Linux process accounting units are unavailable');
  const controllerStat = { stat: openSync('/proc/self/stat', 'r') };
  let child, files, stopped, lastCpu, lastAt, phase, closedCpu = 0, last = 0, credit, interval, scopeAt;
  const expected = () => [process.pid, ...(child?.pid && child.exitCode === null && child.signalCode === null ? [child.pid] : [])];
  const parentCpu = () => {
    const { user, system } = process.cpuUsage();
    return (user + system) / 1000;
  };
  const cgroupCpuUsec = () => Number(readCgroup('cpu.stat').match(/^usage_usec (\d+)/m)?.[1]);
  const cgroupCpu = () => cgroupCpuUsec() / 1000;
  const throttled = () => Number(readCgroup('cpu.stat').match(/^nr_throttled (\d+)/m)?.[1]) || 0;
  function sample() {
    const now = performance.now();
    const bot = processGroup(child?.pid, units, files);
    const controller = processGroup(process.pid, units, controllerStat, false);
    last = Math.max(last, bot.cpu);
    let counters;
    if (config.kernel) {
      try {
        counters = verifyScope(expected(), report.kernelEvidence);
        const e = report.kernelEvidence;
        e.maxScopeGapMs = Math.max(e.maxScopeGapMs ?? 0, scopeAt === undefined ? 0 : now - scopeAt);
        scopeAt = now;
        e.scopeChecks = (e.scopeChecks ?? 0) + 1;
        if (e.maxScopeGapMs > 2000) throw Error('Kernel scope sampling gap');
        e.peakBytes = counters.peak;
        e.cpuUsec = counters.cpuUsec;
      } catch {
        report.kernelEvidence.complete = false;
        abort.abort('kernel-accounting-lost');
        return;
      }
    }
    const current = counters ? counters.current : controller.rss + bot.rss;
    const observed = Math.max(current, counters?.peak ?? 0);
    report.peakBytes = Math.max(report.peakBytes, observed);
    report.peakBotRssBytes = Math.max(report.peakBotRssBytes, bot.rss);
    report.peakControllerRssBytes = Math.max(report.peakControllerRssBytes, controller.rss);
    if (observed >= thresholds.peak && !abort.signal.aborted) abort.abort('absolute-memory-limit');
    if (!config.kernel) pressureUpdate(current);
    if (phase && current > 0) {
      phase.exactSampledPeak = Math.max(phase.exactSampledPeak, current);
      phase.peakBotRss = Math.max(phase.peakBotRss, bot.rss);
      phase.peakControllerRss = Math.max(phase.peakControllerRss, controller.rss);
      phase.hist.record(current);
      phase.sum += current;
      phase.samples++;
      const currentCpu = closedCpu + last + controller.cpu;
      phase.peakCpu = Math.max(phase.peakCpu, (currentCpu - phase.previousCpu) /
        Math.max(now - phase.previousAt, 1));
      phase.previousCpu = currentCpu;
      phase.previousAt = now;
    }
    if (child && config.target.mode === 'budget' && child.exitCode === null && child.signalCode === null && !abort.signal.aborted) {
      credit = Math.min(15, credit + (now - lastAt) * allocation - (last - lastCpu));
      const stop = credit < 0;
      if (stop !== stopped) {
        if (child.kill(stop ? 'SIGSTOP' : 'SIGCONT') && stop) report.governorPauses++;
        stopped = stop;
      }
    } else if (stopped) {
      child?.kill('SIGCONT');
      stopped = false;
    }
    lastCpu = last;
    lastAt = now;
  }
  const cpu = () => config.kernel ? cgroupCpu() : closedCpu + last + parentCpu();
  interval = setInterval(sample, sampleMs);
  return {
    begin(name) {
      const startCpu = cpu();
      phase = { name, started: performance.now(), cpu: startCpu, botCpu: closedCpu + last, hist: createHistogram(),
        sum: 0, samples: 0, exactSampledPeak: 0, peakBotRss: 0, peakControllerRss: 0, throttles: throttled(), previousAt: performance.now(),
        previousCpu: closedCpu + last + processGroup(process.pid, units, controllerStat, false).cpu, peakCpu: 0 };
      sample();
    },
    end() {
      sample();
      const durationMs = performance.now() - phase.started;
      const endCpu = cpu();
      const serviceVcpu = (endCpu - phase.cpu) / durationMs;
      const result = { seconds: durationMs / 1000,
        ...(config.kernel ? { cpuStartUsec: Math.round(phase.cpu*1000), cpuEndUsec: Math.round(endCpu*1000) } : {}), peakBytes: phase.exactSampledPeak, histogramUpperBytes: phase.hist.max,
        peakBotRssBytes: phase.peakBotRss, peakControllerRssBytes: phase.peakControllerRss, averageBytes: Math.round(phase.sum / (phase.samples || 1)),
        p95Bytes: phase.hist.percentile(95), serviceVcpu, cpuPercentOfAllocation: round(serviceVcpu / allocation * 100),
        botVcpu: round((closedCpu + last - phase.botCpu) / durationMs * 1000) / 1000,
        peakSampleVcpu: round(phase.peakCpu), cpuThrottles: config.kernel ? throttled() - phase.throttles : null,
        samples: phase.samples };
      report.phases[phase.name] = result;
      phase = null;
      return result;
    },
    watch(process, role) {
      // The new fork already exists; register it before the next scope check.
      closeProcessFiles(files);
      closedCpu += last;
      last = lastCpu = 0;
      lastAt = performance.now();
      credit = 15;
      child = process;
      if (config.kernel) {
        try {
          verifyMember(child.pid);
          const e = report.kernelEvidence;
          e.childrenVerified = true;
          const lifecycle = { sequence: ++e.registeredChildren, pid: child.pid, role, reaped: false, exitCode: null, signal: null };
          e.childLifecycle.push(lifecycle);
          child.once('exit', (code, signal) => {
            lifecycle.reaped = true; lifecycle.exitCode = code; lifecycle.signal = signal;
            e.reapedChildren++;
            if (code !== 0 || signal !== null) e.complete = false;
          });
        }
        catch { report.kernelEvidence.complete = false; abort.abort('kernel-membership-lost'); }
      }
      files = openProcessFiles(child.pid);
      stopped = false;
      sample();
    },
    close() {
      sample();
      clearInterval(interval);
      closeProcessFiles(files);
      closeProcessFiles(controllerStat);
      if (stopped) child?.kill('SIGCONT');
      if (config.kernel) {
        try {
          const final = verifyScope([process.pid], report.kernelEvidence);
          if (report.kernelEvidence.registeredChildren !== report.kernelEvidence.reapedChildren) throw Error('Unreaped child');
          report.kernelEvidence.peakBytes = final.peak;
          report.kernelEvidence.cpuUsec = final.cpuUsec;
          report.peakBytes = Math.max(report.peakBytes, final.peak);
          if (!protectedScope()) throw Error('Kernel isolation changed');
          report.kernelEvidence.finalScopeVerified = true;
        }
        catch { report.kernelEvidence.complete = false; abort.abort('kernel-membership-lost'); }
      }
    },
  };
}

function summarize(rows) {
  const latencies = rows.map(row => row.wallMs).sort((a,b) => a - b);
  const p = value => latencies.length ? round(latencies[Math.ceil(latencies.length * value) - 1]) : null;
  const battleReplies = rows.filter(row => row.kind === 'battle' && row.firstMs != null && row.status === 'accepted');
  return { attempted: rows.length, accepted: rows.filter(row => row.status === 'accepted').length,
    rejected: rows.filter(row => row.status && !['accepted', 'failed'].includes(row.status)).length,
    cooldowns: rows.filter(row => /cooldown/.test(row.status ?? '')).length,
    playerBusy: rows.filter(row => row.status === 'player-busy').length,
    completed: rows.filter(row => row.completed).length, responded: rows.filter(row => row.firstMs != null).length,
    unrespondedCooldowns: rows.filter(row => row.firstMs == null && row.status === 'cooldown').length,
    missing: rows.filter(row => !row.completed || (row.firstMs == null && !['cooldown', 'generator-overload'].includes(row.status))).length,
    generatorOverload: rows.filter(row => row.status === 'generator-overload').length,
    failed: rows.filter(row => row.error || row.status === 'failed').length,
    battlePngs: rows.filter(row => row.pngBytes).length, battleTextFallbacks: battleReplies.filter(row => !row.pngBytes).length,
    p50Ms: p(.5), p95Ms: p(.95), p99Ms: p(.99) };
}


function markdown(report) {
  const sections = Object.entries(report.phases).map(([phase, row]) => {
    const { commands: c } = row;
    return `| ${phase} | ${row.seconds} | ${row.peakBytes} | ${row.serviceVcpu} | ${c?.attempted ?? '—'} | ${c?.completed ?? '—'} | ${c?.responded ?? '—'} | ${c?.p95Ms ?? '—'} |`;
  });
  return [
    '# Zoo V2 performance report', '',
    `Commit \`${report.commit}\` · Mode \`${report.mode}\` · **${report.acceptance.decision}**`, '',
    `Combined observed peak **${report.peakBytes} bytes**. Sampling interval ${sampleMs} ms. A sampled peak is not a guaranteed maximum.`, '',
    '| Phase | Seconds | Peak bytes | Service vCPU | Attempted | Completed | Replied | p95 ms |',
    '|---|---:|---:|---:|---:|---:|---:|---:|', ...sections, '',
    '## Environment and workload', '',
    `Node ${report.node} · ${report.players} synthetic players · Seed \`${report.seed}\`.`,
    `Sustained schedule ${report.targetRates.sustained} commands/s. Distribution ${Object.entries(report.weights)
      .map(([kind, share]) => `${kind} ${share}%`).join(', ')}.`,
    `Memory accounting ${report.kernelEnforced ? 'dedicated cgroup current and kernel peak' : 'combined controller and bot RSS'}.`, '',
    '## Latency, database and Canvas', '',
    `Startup ${round(report.startup?.startupMs ?? 0)} ms. First battle ${report.firstBattle ? round(report.firstBattle.wallMs) + ' ms' : 'unmeasured'}.`,
    ...Object.entries(report.phases).filter(([, row]) => row.commands).map(([phase, { commands: c }]) =>
      `- ${phase} accepted ${c.accepted}, rejected ${c.rejected}, missing ${c.missing}, failed ${c.failed}, PNGs ${c.battlePngs}. ` +
      `Latency p50/p95/p99 ${c.p50Ms}/${c.p95Ms}/${c.p99Ms} ms.`), '',
    `MongoDB queries ${report.latest?.db?.count ?? 'unmeasured'}, duration p95 ${report.latest?.db?.p95 ?? 'unmeasured'} ms, ` +
    `transaction retries ${report.latest?.transactions?.retries ?? 'unmeasured'}.`,
    `Canvas maximum active ${report.latest?.renders?.maxActive ?? 'unmeasured'}, queue ${report.latest?.renders?.maxQueue ?? 'unmeasured'}, ` +
    `sprite cache ${report.latest?.renders?.maxSprites ?? 'unmeasured'}.`, '',
    '## Integrity and recovery', '',
    `Reconciled receipts ${report.integrity?.receipts ?? 'unverified'}, battles ${report.integrity?.battles ?? 'unverified'}, ` +
    `players ${report.integrity?.checkedPlayers ?? 'unverified'}. Unexpected exits ${report.unexpectedExits}.`,
    `Integrity violations ${report.integrity ? JSON.stringify(report.integrity.violations) : 'unverified'}. ` +
    `Fault cases recorded: ${Object.keys(report.faults).join(', ') || 'none'}.`, '',
    `Acceptance checks needing attention: ${report.acceptance.failed.join(', ') || 'none'}.`, '',
    'Trading and Quiz manual acceptance **SKIPPED**. Discord replies and attachments used an internal transport.', '',
    'The JSON report includes per-phase resources, command timings, database/pool, Canvas, faults, and receipt reconciliation.',
  ].join('\n') + '\n';
}

async function main() {
  const config = options(process.argv.slice(2));
  const { target } = config;
  const git = (app, ...args) => execFileSync('git', ['-C', app, ...args], { encoding: 'utf8' }).trim();
  const report = { schema: 2, mode: target.mode, node: process.version, date: new Date().toISOString(),
    harnessCommit: git(root, 'rev-parse', 'HEAD'), harnessWorktreeModified: Boolean(git(root, 'status', '--porcelain')),
    commit: execFileSync('git', ['-C', config.app, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    worktreeModified: Boolean(execFileSync('git', ['-C', config.app, 'status', '--porcelain'], { encoding: 'utf8' }).trim()),
    kernelEnforced: config.kernel, kernelCpu: config.cpu, kernelMemoryBytes: config.memory,
    kernelEvidence: config.kernelEvidence && { ...config.kernelEvidence, complete: true, childrenVerified: false, scopeChecks: 0, maxScopeGapMs: 0, finalScopeVerified: false }, seed: config.seed, players: config.players,
    memoryExperiment: config.memoryExperiment, controllerExecArgv: process.execArgv,
    botRuntime: botRuntime(config.memoryExperiment), memoryProfiles: config.memoryDetail ? {} : undefined,
    allocation, phasesRequested: config.phases, weights: config.weights, targetRates: { normal: config.normalRate, sustained: config.rate },
    phases: {}, faults: {}, manualAcceptance: { trading: 'SKIPPED', quiz: 'SKIPPED' },
    peakBytes: 0, peakBotRssBytes: 0, peakControllerRssBytes: 0, governorPauses: 0,
    unexpectedExits: 0, controlledRestarts: 0 };
  const abort = new AbortController();
  const watchdog = setTimeout(() => abort.abort('run-time-limit'),
    (Object.values(config.phases).reduce((a,b) => a+b, 0) + 180) * 1000).unref();
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => abort.abort('interrupted'));
  let bot, botReady = false, lastMemoryClass;
  const controls = monitoring(config, report, abort, bytes => {
    const classification = bytes >= thresholds.emergency ? 4 : bytes >= 260_000_000 ? 3 :
      bytes >= thresholds.elevated ? 2 : bytes >= 230_000_000 ? 1 : 0;
    if (botReady && bot?.connected && classification !== lastMemoryClass) {
      lastMemoryClass = classification;
      bot.send({ type: 'memory', bytes }, () => {});
    }
  });
  const env = { PATH: process.env.PATH, LANG: 'C.UTF-8', KEO_PERF_MODE: target.mode, KEO_PERF_DATABASE: target.database,
    KEO_PERF_PROFILE: config.profile ? '1' : '0', KEO_PERF_SEED: config.seed,
    ...(config.memoryDetail ? { KEO_PERF_MEMORY_DETAIL: '1' } : {}),
    KEO_PERF_APP: config.app, ...(target.mode === 'hosted' ? {
      KEO_PERF_HOST: target.host, KEO_PERF_REPLICA: target.replica, KEO_PERF_CONFIRM: target.database,
      KEO_PERF_ATLAS_URI: process.env.KEO_PERF_ATLAS_URI,
    } : {}) };
  let marker, expectedExit, startedPhase, serial = 0, sequence = 0;
  let health;
  const pending = new Map();
  const inflight = new Set();
  const scheduled = new Map();
  const rand = random(config.seed);
  const scheduleDigest = createHash('sha256');
  const pngs = new Map();
  let lastBattle;
  function profileMemory(name) {
    if (!config.memoryDetail) return;
    const { heapSnapshot, mappings } = require('./test-support/zoo-memory-profile.cjs');
    const controller = { ...heapSnapshot(), mappings: mappings(process.pid) };
    report.memoryProfiles[name] = { controller, bot: bot?.pid && bot.exitCode === null ? { mappings: mappings(bot.pid) } : undefined };
  }
  function startPhase(name) { controls.begin(name); startedPhase = name; }
  function endPhase(rows) {
    const record = controls.end();
    startedPhase = null;
    if (rows) {
      record.commands = summarize(rows);
      record.throughput = round(rows.length / record.seconds);
      record.byKind = Object.fromEntries([...new Set(rows.map(row => row.kind))].map(kind =>
        [kind, summarize(rows.filter(row => row.kind === kind))]));
    }
    return record;
  }

  function forkScript(file, args, extra = {}, preload) {
    const runtime = preload ? botRuntime(config.memoryExperiment) :
      { env: {}, args: ['--max-old-space-size=128', '--max-semi-space-size=8'] };
    const child = fork(file, args, { env: { ...env, ...extra, ...runtime.env }, stdio: ['ignore','ignore','ignore','ipc'],
      execArgv: [...(preload ? ['--require', preload] : []), ...runtime.args] });
    controls.watch(child, preload ? 'bot' : args[0]);
    return child;
  }
  async function fixture(action, packet) {
    const child = forkScript(join(support, 'zoo-perf-fixture.cjs'), [action]);
    const ended = once(child, 'exit');
    const timeout = setTimeout(() => child.kill('SIGKILL'), 60000).unref();
    const cancel = () => child.kill('SIGTERM');
    abort.signal.addEventListener('abort', cancel, { once: true });
    try {
      const ready = await Promise.race([once(child, 'message').then(([data]) => data), ended.then(() => ({}))]);
      if (!ready.ready) throw Error(`fixture-${action}-failed`);
      const answerPromise = once(child, 'message').then(([data]) => data);
      const evidencePath = join(config.out, 'audit-integrity.json');
      child.send(action === 'audit' ? { ...packet, evidencePath } : packet);
      const answer = await Promise.race([answerPromise, ended.then(() => ({}))]);
      if (answer.error || !answer.result) throw Error(`fixture-${action}-failed`);
      if (action === 'audit') {
        const bytes = readFileSync(evidencePath);
        assert.equal(createHash('sha256').update(bytes).digest('hex'), answer.digest);
        assert.deepEqual(JSON.parse(bytes), answer.result);
        child.send({ auditStored: answer.digest });
      }
      const [code] = await ended;
      if (code !== 0) throw Error(`fixture-${action}-exit`);
      return answer.result;
    } finally {
      clearTimeout(timeout);
      abort.signal.removeEventListener('abort', cancel);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    }
  }

  function call(type, data = {}) {
    const request = ++serial;
    return new Promise(resolveCall => {
      const finish = value => {
        clearTimeout(timer);
        pending.delete(request);
        resolveCall(value);
      };
      const timer = setTimeout(() => finish({ error: 'ipc-timeout' }), 20000);
      pending.set(request, finish);
      if (!bot?.connected) return finish({ error: 'bot-unavailable' });
      bot.send({ request, type, ...data }, error => { if (error) finish({ error: 'ipc-send' }); });
    });
  }

  async function boot() {
    expectedExit = false;
    botReady = false;
    lastMemoryClass = undefined;
    bot = forkScript(join(config.app, 'index.js'), [], { PORT: '0', DISCORD_TOKEN: 'isolated-zoo-performance',
      MONGO_URI: target.uri, ZOO_V2_ENABLED: '1', ZOO_V2_FINAL: '0', ZOO_V2_RANKED: '0',
      ZOO_V2_BOSS: '0', ZOO_V2_TOURNAMENT: '0', ZOO_CUTOVER_ID: marker }, join(support, 'zoo-perf-worker.cjs'));
    const ready = Promise.withResolvers();
    bot.on('message', packet => {
      if (packet.phase === 'ready') { botReady = true; ready.resolve(packet); }
      if (packet.request) pending.get(packet.request)?.(packet.result ?? { error: packet.error });
    });
    bot.on('exit', () => {
      botReady = false;
      if (!expectedExit) report.unexpectedExits++;
      for (const finish of pending.values()) finish({ error: 'bot-exit' });
      ready.resolve(null);
    });
    const timer = setTimeout(() => ready.resolve(null), 20000);
    const state = await ready.promise;
    clearTimeout(timer);
    if (!state) throw Error('bot-startup-failed');
    return state;
  }

  async function stop() {
    if (!bot || bot.exitCode !== null || bot.signalCode !== null) return false;
    expectedExit = true;
    const ended = once(bot, 'exit');
    if (bot.connected) bot.send({ type: 'stop' }, () => {});
    else bot.kill('SIGTERM');
    const timeout = setTimeout(() => bot.kill('SIGKILL'), 18000).unref();
    const [code] = await ended;
    clearTimeout(timeout);
    return code === 0;
  }

  function request(kind, extras = {}) {
    const [_, variants, permanent] = commands[kind];
    const id = 'perf-' + String(++sequence).padStart(7,'0');
    const content = extras.content ?? variants[Math.floor(rand() * variants.length)];
    const job = { id, actor: roster(sequence % Math.max(config.players - 24, 1)), kind, content,
      operation: permanent ?? ledgerKind(content), ...extras };
    scheduleDigest.update(JSON.stringify([job.id, job.actor, job.kind, job.content, job.operation ?? null]) + '\n');
    return job;
  }
  async function dispatch(job) {
    const start = performance.now();
    const row = inflight.size >= 24 ? { status: 'generator-overload' } : await call('command', job);
    const completed = row.latencyMs !== undefined || row.status === 'generator-overload';
    const key = 'zoo:' + job.id;
    const accepted = row.status === 'accepted' && row.firstMs != null;
    const prior = scheduled.get(key);
    if (job.operation && row.status !== 'generator-overload') {
      scheduled.set(key, { id: key, actor: job.actor, kind: job.operation, accepted: accepted || Boolean(prior?.accepted) });
    }
    if (job.kind === 'battle' && accepted && !job.fault) lastBattle = job;
    if (row.pngDigest && !job.fault) pngs.set(job.id, row.pngDigest);
    return { ...row, kind: job.kind, wallMs: performance.now() - start, completed };
  }

  async function workload(seconds, rate) {
    const rows = [];
    const started = performance.now();
    const count = Math.floor(seconds * rate);
    for (let i = 0; i < count && !abort.signal.aborted; i++) {
      const due = started + (i + rand() * .75) * 1000 / rate;
      await wait(Math.max(0, due - performance.now()), undefined, { signal: abort.signal }).catch(() => {});
      if (abort.signal.aborted) break;
      let roll = rand() * 100;
      const kind = Object.keys(commands).find(key => (roll -= config.weights[key]) < 0) ?? 'hunt';
      const pendingJob = dispatch(request(kind)).then(row => rows.push(row)).finally(() => inflight.delete(pendingJob));
      inflight.add(pendingJob);
    }
    await Promise.allSettled(inflight);
    await wait(Math.max(0, started + seconds * 1000 - performance.now()), undefined, { signal: abort.signal }).catch(() => {});
    return rows;
  }

  async function rest(seconds) {
    const samples = [];
    const until = performance.now() + seconds * 1000;
    do {
      const snapshot = await call('sample');
      samples.push({ ...snapshot.heap, otherResidentEstimate: snapshot.otherResidentEstimate,
        activePlayers: snapshot.activePlayers, collectors: snapshot.collectors,
        resources: snapshot.resources, poolOpen: snapshot.pool?.open, eventLoop: snapshot.loop });
      if (snapshot.heap) report.latest = snapshot;
      await wait(Math.max(0, Math.min(5000, until - performance.now())), undefined, { signal: abort.signal }).catch(() => {});
    } while (!abort.signal.aborted && performance.now() < until);
    return samples;
  }

  try {
    if (target.mode === 'hosted') {
      health = createServer((req, res) => {
        const healthy = req.url === '/' && req.method === 'GET' && botReady && !abort.signal.aborted;
        res.writeHead(healthy ? 200 : 503, { 'Content-Type': 'text/plain' });
        res.end(healthy ? 'Synthetic performance test running\n' : 'Synthetic performance test unavailable\n');
      }).listen(config.port, '0.0.0.0');
      await once(health, 'listening');
    }
    profileMemory('controller-start');
    startPhase('fixture');
    if (abort.signal.aborted) throw Error('aborted-before-fixture');
    marker = (await fixture('seed', { players: config.players })).cutoverId;
    endPhase();
    if (abort.signal.aborted) throw Error('aborted-during-fixture');

    startPhase('cold');
    report.startup = await boot();
    report.initial = await call('sample');
    profileMemory('bot-ready');
    const cold = [await dispatch(request('battle'))];
    report.firstBattle = cold[0];
    endPhase(cold);
    report.coldApplication = await call('sample');
    profileMemory('first-battle');

    for (const phase of ['idle', 'normal', 'sustained', 'burst', 'drain']) {
      if (abort.signal.aborted) break;
      const profiling = phase === 'sustained' && config.profile;
      if (profiling && (await call('profile-start')).error) throw Error('profiler-start');
      startPhase(phase);
      let rows, samples;
      if (phase === 'idle' || phase === 'drain') samples = await rest(config.phases[phase]);
      else if (phase === 'burst') {
        const kinds = ['hunt','battle','battle','zoo','gear','account'];
        rows = await Promise.all(Array.from({ length: 24 }, (_, i) =>
          dispatch(request(kinds[i % kinds.length], { actor: roster(config.players - 24 + i) }))));
      } else rows = await workload(config.phases[phase], phase === 'normal' ? config.normalRate : config.rate);
      const record = endPhase(rows);
      if (profiling) {
        const { profile } = await call('profile-stop');
        if (!profile) throw Error('profiler-stop');
        mkdirSync(config.out, { recursive: true });
        writeFileSync(join(config.out, 'sustained.cpuprofile'), JSON.stringify(profile), { mode: 0o600 });
      }
      if (samples) record.applicationSamples = samples;
      const current = await call('sample');
      if (current.heap) report.latest = current;
      record.application = current;
      profileMemory(phase);
    }

    if (config.faults && !abort.signal.aborted && lastBattle) {
      startPhase('faults');
      const priorBattle = lastBattle;
      const before = await call('sample');
      for (const fault of ['attachment','canvas','disconnect']) {
        await wait(3100);
        const row = await dispatch({ ...priorBattle, fault });
        report.faults[fault] = row;
      }
      for (const fault of ['timeout', 'retry']) {
        const armed = await call('faultpoint', { fault });
        report.faults[fault] = armed.armed ? await dispatch(request('hunt')) : { skipped: 'test commands unavailable' };
      }
      const uncertain = request('hunt');
      const armed = await call('faultpoint', { fault: 'uncertain' });
      report.faults.uncertain = armed.armed ? await dispatch(uncertain) : { skipped: 'test commands unavailable' };
      await wait(6200);
      report.faults.uncertainReplay = await dispatch(uncertain);
      report.faults.beforeRestart = await call('sample');
      report.faults.shutdown = await stop();
      await boot();
      report.controlledRestarts++;
      report.faults.repeatedAfterRestart = await dispatch(priorBattle);
      report.faults.afterRestart = await call('sample');
      const fallback = row => row?.status === 'accepted' && row.firstMs != null && row.pngBytes === 0;
      report.faults.checks = {
        attachmentFallback: fallback(report.faults.attachment), canvasFallback: fallback(report.faults.canvas),
        databaseUnavailableReply: report.faults.disconnect.status === 'database-unavailable' && report.faults.disconnect.firstMs != null,
        timeoutReply: report.faults.timeout.status === 'maintenance' && report.faults.timeout.firstMs != null,
        retriedTransaction: report.faults.retry.status === 'accepted' &&
          report.faults.beforeRestart.transactions?.retries > (before.transactions?.retries ?? 0),
        uncertainCommitReplay: report.faults.uncertain.status === 'accepted' && report.faults.uncertain.firstMs != null &&
          report.faults.uncertainReplay.status === 'accepted' && report.faults.uncertainReplay.firstMs != null &&
          (report.faults.beforeRestart.pool?.uncertainCommitFailures ?? 0) > (before.pool?.uncertainCommitFailures ?? 0),
        restartReplay: report.faults.shutdown && report.faults.repeatedAfterRestart.status === 'accepted' &&
          report.faults.repeatedAfterRestart.firstMs != null && !report.faults.afterRestart.unhandled,
      };
      endPhase();
    }
  } catch (error) {
    report.failure = ['fixture-seed-failed', 'bot-startup-failed'].includes(error.message) ? error.message : 'run-stopped';
  } finally {
    if (startedPhase) endPhase();
    if (abort.signal.aborted) report.failure = abort.signal.reason;
    startPhase('shutdown');
    const clean = await stop();
    endPhase();
    if (bot) report.gracefulShutdown = clean;
    if (marker && !abort.signal.aborted) {
      startPhase('audit');
      try { report.integrity = await fixture('audit', { schedule: [...scheduled.values()], drop: config.drop }); }
      catch { report.failure ??= 'fixture-audit-failed'; }
      endPhase();
    }
    // Revision checks are part of the measured lifetime, including their kernel peak.
    report.finalCommit = git(config.app, 'rev-parse', 'HEAD');
    report.finalWorktreeModified = Boolean(git(config.app, 'status', '--porcelain'));
    report.finalHarnessCommit = config.app === root ? report.finalCommit : git(root, 'rev-parse', 'HEAD');
    report.finalHarnessWorktreeModified = config.app === root ? report.finalWorktreeModified : Boolean(git(root, 'status', '--porcelain'));
    controls.close();
    health?.close();
    clearTimeout(watchdog);
  }
  if (abort.signal.aborted) report.failure = abort.signal.reason;
  report.scheduleDigest = scheduleDigest.digest('hex');
  report.renderDigest = createHash('sha256').update(JSON.stringify([...pngs].sort(([a],[b])=>a.localeCompare(b)))).digest('hex');
  report.renderDigestCount = pngs.size;
  report.scheduledOperations = scheduled.size;
  report.expectedReceipts = [...scheduled.values()].filter(row => row.accepted).length;
  report.acceptance = acceptance(report, config);
  mkdirSync(config.out, { recursive: true });
  const resultJson = JSON.stringify(report, null, 2) + '\n';
  writeFileSync(join(config.out, 'report.json'), resultJson);
  writeFileSync(join(config.out, 'report.md'), markdown(report));
  if (target.mode === 'hosted') {
    const bytes = Buffer.from(resultJson);
    for (let i = 0; i < bytes.length; i += 2400) {
      console.log('KEO_PERF_REPORT', i, bytes.subarray(i, i + 2400).toString('base64'));
    }
  }
  console.log(JSON.stringify({ output: config.out, ...report.acceptance, peakBytes: report.peakBytes }));
  process.exitCode = report.acceptance.failed.length ? 1 : 0;
}

if (require.main === module) main().catch(() => {
  console.error('Performance test configuration or reporting failed. Check the documented isolation and resource settings.');
  process.exitCode = 2;
});

module.exports = { options, random, summarize, acceptance, parseProcStat };
