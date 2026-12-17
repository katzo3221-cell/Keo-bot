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
  const { report, config } = acceptanceFixture();
  assert.equal(acceptance(report, config).decision, 'PASSED');
  assert.ok(acceptance({ ...report, kernelEnforced: false, mode: 'local' }, { ...config, kernel: false }).failed.includes('exact-kernel-peak-required'));
  assert.ok(acceptance({ ...report, kernelEvidence: undefined }, config).failed.includes('exact-kernel-peak-required'));
  assert.ok(acceptance({ ...report, kernelEvidence: { ...report.kernelEvidence, complete: false } }, config).failed.includes('exact-kernel-peak-required'));
  assert.ok(acceptance({ ...report, kernelEvidence: { ...report.kernelEvidence, controllerIncluded: false } }, config).failed.includes('exact-kernel-peak-required'));
  assert.ok(acceptance(report, { ...config, memoryExperiment: 'pool4' }).failed.includes('diagnostic-memory-experiment'));
  assert.ok(acceptance({ ...report, peakBytes: 300_000_000, kernelEvidence: { ...report.kernelEvidence, peakBytes: 300_000_000 } }, config).failed.includes('absolute-memory-limit'));
  assert.ok(acceptance(report, { ...config, phases: { ...config.phases, idle: 1 } }).failed.includes('measured-phase-duration'));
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
    'cpu.max':'15000 100000','memory.max':'536870912','memory.current':'1000000','memory.peak':'2000000','cpu.stat':'usage_usec 100' };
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

function acceptanceFixture() {
  const config = { kernel:true, rate:4.5, normalRate:.5, phases:{ idle:300,normal:600,sustained:1800,drain:600 } };
  const command = (n,png=0) => ({ attempted:n,accepted:n,rejected:0,completed:n,responded:n,missing:0,failed:0,
    generatorOverload:0,cooldowns:0,unrespondedCooldowns:0,playerBusy:0,battlePngs:png,battleTextFallbacks:0,p50Ms:10,p95Ms:20,p99Ms:30 });
  const phase = (seconds,peakBytes,commands) => ({ seconds,peakBytes,averageBytes:peakBytes-1,samples:10,serviceVcpu:.05,commands });
  const commit='a'.repeat(40);
  const report={ mode:'kernel',kernelEnforced:true,kernelCpu:'15000 100000',kernelMemoryBytes:536870912,
    commit,harnessCommit:commit,finalCommit:commit,finalHarnessCommit:commit,
    worktreeModified:false,harnessWorktreeModified:false,finalWorktreeModified:false,finalHarnessWorktreeModified:false,
    scheduleDigest:'b'.repeat(64),players:192,weights:{hunt:35,zoo:15,gear:10,account:10,battle:20,animal:5,team:5},
    phasesRequested:config.phases,targetRates:{normal:.5,sustained:4.5},
    peakBytes:299999999,kernelEvidence:{version:2,dedicatedAtStart:true,controllerIncluded:true,childrenVerified:true,
      complete:true,isolationProtected:true,scopeChecks:200000,maxScopeGapMs:30,finalScopeVerified:true,cpuMax:'15000 100000',memoryMax:'536870912',initialPeakBytes:1000000,peakBytes:299999999,initialCpuUsec:100,cpuUsec:200000000,
      registeredChildren:3,reapedChildren:3,childLifecycle:['seed','bot','audit'].map((role,i)=>({sequence:i+1,pid:100+i,role,reaped:true,exitCode:0,signal:null}))},
    phases:{fixture:phase(1,100000000),cold:phase(1,140000000,command(1,1)),idle:phase(300,159999999),
      normal:phase(600,199999999,command(300)),sustained:phase(1800,249999999,command(8100,1000)),
      burst:phase(1,200000000,command(24)),drain:{...phase(600,200000000),application:{activePlayers:0,collectors:0,unhandled:0,heap:{rss:100000000}}},
      shutdown:phase(1,200000000),audit:phase(1,200000000)},
    renderDigest:'d'.repeat(64),renderDigestCount:1001,latest:{unhandled:0,renders:{maxActive:1,png:1001,fallback:0}},unexpectedExits:0,controlledRestarts:0,gracefulShutdown:true,
    scheduledOperations:5000,expectedReceipts:4900,integrity:{violations:{},checkedPlayers:192,fences:32,receipts:4900,battles:1001,
      scheduledOperations:5000,expectedReceipts:4900,matchedReceipts:4900,missingExpectedReceipts:0,ledgerDigest:'c'.repeat(64)} };
  let cpu=100;
  for(const phase of Object.values(report.phases)) { phase.cpuStartUsec=cpu; cpu+=Math.round(phase.seconds*phase.serviceVcpu*1e6); phase.cpuEndUsec=cpu; }
  report.kernelEvidence.cpuUsec=cpu+100;
  return {report,config};
}
test('acceptance rejects absent, malformed and contradictory evidence', () => {
  const cases = [
    ['missing drain', r=>delete r.phases.drain,'incomplete-phase-evidence'],
    ['missing shutdown',r=>delete r.gracefulShutdown,'graceful-shutdown'],
    ['short actual phases',r=>{for(const p of Object.values(r.phases))p.seconds=1;},'measured-phase-duration'],
    ['rounded short phase',r=>r.phases.idle.seconds=299.999,'measured-phase-duration'],
    ['missing sample count',r=>delete r.phases.idle.samples,'incomplete-phase-evidence'],
    ['incomplete command',r=>r.phases.sustained.commands.completed--,'command-reliability'],
    ['missing response',r=>r.phases.sustained.commands.responded--,'command-reliability'],
    ['malformed count',r=>r.phases.sustained.commands.attempted='8100','command-reliability'],
    ['null latency',r=>r.phases.normal.commands.p95Ms=null,'response-p95'],
    ['nonzero collectors',r=>r.phases.drain.application.collectors=1,'undrained-operations-or-collectors'],
    ['missing active count',r=>delete r.phases.drain.application.activePlayers,'undrained-operations-or-collectors'],
    ['empty ledger',r=>r.integrity={},'integrity'],
    ['missing receipt',r=>r.integrity.missingExpectedReceipts=1,'integrity'],
    ['wrong fence count',r=>r.integrity.fences=31,'integrity'],
    ['mismatched harness',r=>r.finalHarnessCommit='b'.repeat(40),'unverified-worktree'],
    ['missing CPU',r=>delete r.kernelEvidence.cpuUsec,'exact-kernel-peak-required'],
    ['malformed CPU',r=>r.kernelEvidence.cpuUsec='200000000','exact-kernel-peak-required'],
    ['missing phase CPU',r=>delete r.phases.sustained.cpuEndUsec,'exact-kernel-peak-required'],
    ['contradictory phase CPU',r=>r.phases.sustained.serviceVcpu=.001,'exact-kernel-peak-required'],
    ['reversed CPU',r=>r.kernelEvidence.cpuUsec=99,'exact-kernel-peak-required'],
    ['missing lifecycle',r=>delete r.kernelEvidence.childLifecycle,'exact-kernel-peak-required'],
    ['missing reaped count',r=>delete r.kernelEvidence.reapedChildren,'exact-kernel-peak-required'],
    ['unreaped child',r=>r.kernelEvidence.childLifecycle[1].reaped=false,'exact-kernel-peak-required'],
    ['wrong role',r=>r.kernelEvidence.childLifecycle[2].role='bot','exact-kernel-peak-required'],
    ['failed child',r=>r.kernelEvidence.childLifecycle[1].exitCode=2,'exact-kernel-peak-required'],
    ['lost scope',r=>r.kernelEvidence.finalScopeVerified=false,'exact-kernel-peak-required'],
    ['insufficient scope samples',r=>r.kernelEvidence.scopeChecks=1,'incomplete-scope-coverage'],
    ['long monitor gap',r=>r.kernelEvidence.maxScopeGapMs=2001,'exact-kernel-peak-required'],
    ['unqualified Python',r=>r.controller='python-stdlib-qualification','diagnostic-memory-experiment'],
  ];
  for (const [name, mutate, code] of cases) {
    const {report,config}=acceptanceFixture();
    mutate(report);
    const result=acceptance(report,config);
    assert.equal(result.decision,'NOT ACCEPTED',name);
    assert.ok(result.failed.includes(code),name+': '+JSON.stringify(result.failed));
  }
  assert.equal(acceptance(null,null).decision,'NOT ACCEPTED');
});
test('scope samples reject foreign or escaped processes, changed limits and counter resets', () => {
  const {verifyScope}=require('../scripts/test-support/zoo-kernel-evidence.cjs');
  const values={'cgroup.type':'domain','cgroup.stat':'nr_descendants 0\nnr_dying_descendants 0',
    'cgroup.procs':'123\n456','cpu.max':'15000 100000','memory.max':'536870912',
    'memory.current':'1000000','memory.peak':'2000000','cpu.stat':'usage_usec 100'};
  const e={cpuMax:values['cpu.max'],memoryMax:values['memory.max'],initialPeakBytes:1500000,cpuUsec:90};
  const read=k=>values[k]??'';
  assert.equal(verifyScope([123,456],e,read,()=>true).peak,2000000);
  for(const [key,value,pattern] of [
    ['cgroup.procs','123\n456\n789',/Unexpected/],['cgroup.procs','123',/Live child/],
    ['cgroup.stat','nr_descendants 1',/Nested/],['cpu.max','20000 100000',/CPU limit/],
    ['memory.max','600000000',/Memory limit/],['memory.peak','1200000',/peak reset/],
    ['cpu.stat','usage_usec 10',/CPU counter reset/]]) {
    const old=values[key];values[key]=value;
    assert.throws(()=>verifyScope([123,456],e,read,()=>true),pattern);
    values[key]=old;
  }
});
