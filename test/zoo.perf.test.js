'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createMemoryGuard } = require('../utils/zoo/memory');
const memory = require('../utils/zoo/memory');
const { targetFor, verifyTarget } = require('../scripts/test-support/zoo-perf-target.cjs');
const { acceptance, options, random, summarize, parseProcStat } = require('../scripts/zoo-perf');

test('memory protection uses exact decimal boundaries and hysteresis', () => {
  let bytes = 249_999_999;
  const changes = [];
  const read = createMemoryGuard({ read: () => bytes, intervalMs: 0, onChange: state => changes.push(state) });
  assert.equal(read(), 'normal');
  bytes = 250_000_000;
  assert.equal(read(), 'elevated');
  bytes = 280_000_000;
  assert.equal(read(), 'emergency');
  bytes = 260_000_000;
  assert.equal(read(), 'emergency');
  bytes--;
  assert.equal(read(), 'elevated');
  bytes = 230_000_000;
  assert.equal(read(), 'elevated');
  bytes--;
  assert.equal(read(), 'normal');
  assert.deepEqual(changes, ['elevated', 'emergency', 'elevated', 'normal']);
});

test('renderer reuses identical PNGs and trims sprites at elevated pressure before emergency fallback', async t => {
  const { render } = require('../utils/zoo/render');
  const { species } = require('../data/zoo/catalog');
  const canvas = require('@napi-rs/canvas');
  const native = canvas.createCanvas;
  const nativeLoad = canvas.loadImage;
  let state = 'normal';
  let encodes = 0;
  let decodes = 0;
  t.mock.method(memory, 'memoryPressure', () => state);
  t.mock.method(canvas, 'createCanvas', (...args) => {
    const view = native(...args);
    return { getContext: (...options) => view.getContext(...options), encode(...options) {
      encodes++;
      return view.encode(...options);
    } };
  });
  t.mock.method(canvas, 'loadImage', (...args) => {
    decodes++;
    return nativeLoad(...args);
  });
  const outcome = animal => ({ winner: 1, rounds: 77, teams: [[{ id: animal.id, hp: 29, maxHp: 40 }]] });
  const uncommon = species.slice(-16);
  const first = await render(outcome(uncommon[0]));
  assert.deepEqual(first, await render(outcome(uncommon[0])));
  assert.equal(encodes, 1);
  state = 'elevated';
  for (const animal of uncommon.slice(1)) assert.ok(await render(outcome(animal)));
  const before = decodes;
  assert.ok(await render(outcome(uncommon[0])));
  assert.equal(decodes, before + 1);
  state = 'emergency';
  const priorEncodes = encodes;
  assert.equal(await render(outcome(uncommon[0])), null);
  assert.equal(encodes, priorEncodes);
});

test('an active render timeout returns text capacity without starting a second encode early', async t => {
  const { render } = require('../utils/zoo/render');
  const canvas = require('@napi-rs/canvas');
  const native = canvas.createCanvas;
  const started = Promise.withResolvers();
  const released = Promise.withResolvers();
  let active = 0;
  let maximum = 0;
  let encodes = 0;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(canvas, 'createCanvas', (...args) => {
    const surface = native(...args);
    return { getContext: (...options) => surface.getContext(...options), async encode() {
      maximum = Math.max(maximum, ++active);
      if (++encodes === 1) {
        started.resolve();
        await released.promise;
      }
      active--;
      return Buffer.from('fixture PNG');
    } };
  });
  const outcome = rounds => ({ winner: 0, rounds, teams: [[{ id: 'zoo-boss', hp: 1, maxHp: 1 }]] });
  const first = render(outcome(96));
  await started.promise;
  t.mock.timers.tick(6501);
  assert.equal(await first, null);
  const next = render(outcome(97));
  assert.equal(encodes, 1);
  released.resolve();
  assert.ok(await next);
  assert.equal(maximum, 1);
});

test('performance target rejects production and live staging before any collection access', async () => {
  const database = 'zoo_perf_abcdef012345';
  const local = targetFor({ mode: 'local', database });
  assert.match(local.uri, /127\.0\.0\.1:27029/);
  for (const name of ['keo','zoo_stage_live','quiz_ci']) {
    assert.throws(() => targetFor({ mode: 'local', database: name }), /synthetic database/);
  }
  for (const host of ['keo.jckuhe6.mongodb.net','keozoostage.cd24wr2.mongodb.net']) {
    assert.throws(() => targetFor({ mode: 'hosted', database, consent: database, host, replica: 'fixture',
      secret: `mongodb+srv://zoo_perf_test:fixture@${host}/${database}` }), /performance Atlas host/);
  }
  const host = 'different.private.mongodb.net';
  const approved = { mode: 'hosted', database, consent: database, host, replica: 'fixture',
    secret: `mongodb+srv://zoo_perf_test:fixture@${host}/${database}` };
  assert.throws(() => targetFor({ ...approved, secret: approved.secret + '?tls=false' }), /no URI options/);
  assert.throws(() => targetFor({ ...approved, secret: approved.secret.replace('zoo_perf_test','zoo_stage_user') }), /pinned host, user/);
  assert.throws(() => targetFor({ ...approved, consent: undefined }), /explicit consent/i);
  const hosted = targetFor(approved);
  const refusal = {
    databaseName: database, admin: () => ({ command: async () => ({ isWritablePrimary: true, setName: 'fixture' }) }),
    command: async () => ({ authInfo: { authenticatedUsers: [{ user: 'zoo_perf_test', db: 'admin' }],
      authenticatedUserRoles: [{ role: 'readWriteAnyDatabase', db: 'admin' }] } }),
    collection: () => assert.fail('provenance must not be read before validating roles'),
  };
  await assert.rejects(verifyTarget(refusal, hosted, { preparing: true }));
  await assert.rejects(verifyTarget({ ...refusal, admin: () => ({ command: async () =>
    ({ isWritablePrimary: true, setName: 'wrong' }) }) }, local), /replica identity/);
});

test('acceptance never rounds away the absolute memory failure or promotes a short run', () => {
  const config = { kernel: true, rate: 4.5, phases: { idle: 300, normal: 600, sustained: 1800, drain: 600 } };
  const commands = { p95Ms: 20, attempted: 8100, battlePngs: 1 };
  const report = { worktreeModified: false, mode: 'kernel', kernelEnforced: true, kernelCpu: '15000 100000', kernelMemoryBytes: 536870912,
    kernelEvidence: { version: 2, dedicatedAtStart: true, controllerIncluded: true, childrenVerified: true, complete: true, initialPeakBytes: 1000000, peakBytes: 299999999 },
    peakBytes: 299_999_999, phases: {
    cold: { commands }, idle: { peakBytes: 159_999_999 }, normal: { peakBytes: 199_999_999, commands },
    sustained: { peakBytes: 249_999_999, serviceVcpu: .059, commands }, burst: { commands },
  }, latest: { renders: { maxActive: 1 } }, integrity: { violations: {} } };
  assert.equal(acceptance(report, config).decision, 'PASSED');
  assert.ok(acceptance({ ...report, kernelEnforced: false, mode: 'local' }, { ...config, kernel: false }).failed.includes('exact-kernel-peak-required'));
  assert.ok(acceptance({ ...report, kernelEvidence: undefined }, config).failed.includes('exact-kernel-peak-required'));
  assert.ok(acceptance({ ...report, kernelEvidence: { ...report.kernelEvidence, complete: false } }, config).failed.includes('exact-kernel-peak-required'));
  assert.ok(acceptance({ ...report, kernelEvidence: { ...report.kernelEvidence, controllerIncluded: false } }, config).failed.includes('exact-kernel-peak-required'));
  assert.ok(acceptance({ ...report, kernelEvidence: { ...report.kernelEvidence, peakBytes: 300000000 } }, config).failed.includes('absolute-memory-limit'));
  assert.ok(acceptance(report, { ...config, memoryExperiment: 'pool4' }).failed.includes('diagnostic-memory-experiment'));
  assert.deepEqual(acceptance({ ...report, peakBytes: 300_000_000, kernelEvidence: { ...report.kernelEvidence, peakBytes: 300_000_000 } }, config).failed, ['absolute-memory-limit']);
  assert.ok(acceptance(report, { ...config, phases: { ...config.phases, idle: 1 } }).failed.includes('short-or-nonstandard-run'));
  const counts = summarize([{ completed: true, status: 'accepted', firstMs: 2, wallMs: 4 },
    { completed: true, status: 'cooldown', firstMs: null, wallMs: 1 }]);
  assert.equal(counts.rejected, 1);
  assert.equal(counts.responded, 1);
  assert.equal(counts.missing, 0);
  assert.equal(random('reproducible')(), random('reproducible')());
});

test('memory experiments cannot be accepted as full or hosted performance runs', () => {
  const local = ['--mode','local','--idle','4','--normal','8','--sustained','12','--drain','4','--memory-experiment','pool4'];
  assert.equal(options(local).memoryExperiment, 'pool4');
  assert.throws(() => options([...local.slice(0,-1), 'unknown']), /short disposable local diagnostic/);
  assert.throws(() => options(['--mode','budget', ...local.slice(2)]), /short disposable local diagnostic/);
  assert.throws(() => options(['--mode','local','--memory-experiment','arena2']), /short disposable local diagnostic/);
});

test('candidate bot and measured launch path share runtime flags; diagnostics remain isolated', () => {
  const { botRuntime } = require('../scripts/test-support/zoo-runtime-options.cjs');
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const standard = botRuntime();
  assert.deepEqual(standard, {
    env: { MALLOC_ARENA_MAX: '2' },
    args: ['--max-old-space-size=128', '--max-semi-space-size=2'],
  });
  const launch = readFileSync(join(__dirname, '..', 'scripts', 'start-zoo-v2.sh'), 'utf8');
  assert.ok(launch.includes('exec env MALLOC_ARENA_MAX=2 node ' + standard.args.join(' ') + ' index.js'));
  assert.deepEqual(botRuntime('control'), { env: {}, args: ['--max-old-space-size=128', '--max-semi-space-size=8'] });
  assert.deepEqual(botRuntime('pool4').env, { KEO_PERF_EXPERIMENT_POOL4: '1' });
  assert.deepEqual(botRuntime('arena2').args, botRuntime('control').args);
  assert.deepEqual(botRuntime('young2').env, {});
});

test('kernel scope proof refuses missing counters, shared cgroups and excluded children', () => {
  const { validateDedicatedScope, memoryCounters, verifyMember } = require('../scripts/test-support/zoo-kernel-evidence.cjs');
  const values = { 'cgroup.type':'domain','cgroup.procs':'123','cgroup.stat':'nr_descendants 0',
    'cpu.max':'15000 100000','memory.max':'536870912','memory.current':'1000000','memory.peak':'2000000' };
  const read = key => values[key] ?? '';
  assert.equal(validateDedicatedScope(read,123).initialPeakBytes,2000000);
  values['cgroup.procs'] = '123\n456';
  assert.throws(() => validateDedicatedScope(read,123), /only the controller/);
  verifyMember(456,read);
  assert.throws(() => verifyMember(789,read), /outside/);
  values['memory.peak'] = '';
  assert.throws(() => memoryCounters(read), /kernel memory counter/);
  values['memory.peak'] = '999999';
  assert.throws(() => memoryCounters(read), /inconsistent/);
});

test('compact proc parser matches original exact RSS and CPU including unusual comm', () => {
  const fields = ['S',...Array.from({length:40},(_,i)=>String(i+1))];
  fields[11]='101'; fields[12]='27'; fields[21]='12345';
  const row = Buffer.from('42 (weird ) command) '+fields.join(' ')+'\n');
  assert.deepEqual(parseProcStat(row,row.length,4096,10),{cpu:1280,rss:12345*4096});
  const actual = require('node:fs').readFileSync('/proc/self/stat');
  const entries = actual.toString().slice(actual.toString().lastIndexOf(') ')+2).split(' ',22);
  assert.deepEqual(parseProcStat(actual,actual.length,4096,10),{cpu:(+entries[11]+ +entries[12])*10,rss:+entries[21]*4096});
});

test('memory mapping profiles group native files and anonymous pages without paths', () => {
  const { parseMappings } = require('../scripts/test-support/zoo-memory-profile.cjs');
  const rows = parseMappings('1000-2000 r-xp 00000000 08:01 1 /private/path/canvas.node\nRss: 8 kB\nPss: 4 kB\n2000-3000 rw-p 00000000 00:00 0\nRss: 3 kB\nAnonymous: 3 kB\n');
  assert.equal(rows[0].label,'canvas.node');
  assert.equal(rows[0].Rss,8192);
  assert.equal(rows[1].Anonymous,3072);
  assert.ok(!JSON.stringify(rows).includes('/private'));
});

test('idle cache release retains pixel-identical PNG and never interrupts an active encode', async t => {
  const renderer = require('../utils/zoo/render');
  const canvas = require('@napi-rs/canvas');
  const original = canvas.createCanvas;
  t.mock.method(memory, 'memoryPressure', () => 'normal');
  assert.equal(renderer.releaseIdleCache(),true);
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  let encodes=0;
  t.mock.method(canvas,'createCanvas',(...args)=>{
    const view=original(...args);
    return {getContext:(...options)=>view.getContext(...options), async encode(...options) {
      if (++encodes===1) { started.resolve(); await gate.promise; }
      return view.encode(...options);
    }};
  });
  const outcome={winner:0,rounds:21,teams:[[{id:'ant',hp:4,maxHp:10}]]};
  const first=renderer.render(outcome);
  await started.promise;
  assert.equal(renderer.releaseIdleCache(),false);
  gate.resolve();
  const png=await first;
  assert.ok(png?.length>0);
  assert.equal(renderer.releaseIdleCache(),true);
  const again=await renderer.render(outcome);
  assert.deepEqual(again,png);
  assert.equal(encodes,2);
});
