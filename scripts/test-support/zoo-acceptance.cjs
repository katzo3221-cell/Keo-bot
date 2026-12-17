'use strict';

const { thresholds } = require('../../utils/zoo/memory');
const { hasExactPeak } = require('./zoo-kernel-evidence.cjs');
const defaults = { idle: 300, normal: 600, sustained: 1800, drain: 600 };
const weights = { hunt: 35, zoo: 15, gear: 10, account: 10, battle: 20, animal: 5, team: 5 };
const isObject = x => !!x && typeof x === 'object' && !Array.isArray(x);
const count = x => Number.isSafeInteger(x) && x >= 0;
const positive = x => count(x) && x > 0;
const finite = x => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const sha = x => typeof x === 'string' && /^[a-f0-9]{40}$/.test(x);
const digest = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const faultNames = ['attachmentFallback','canvasFallback','databaseUnavailableReply','timeoutReply','retriedTransaction','uncertainCommitReplay','restartReplay'];

function validCommands(c, expected) {
  if (!isObject(c) || !positive(expected) || c.attempted !== expected) return false;
  const fields = ['accepted','rejected','completed','responded','missing','failed','generatorOverload',
    'cooldowns','unrespondedCooldowns','playerBusy','battlePngs','battleTextFallbacks'];
  return fields.every(k => count(c[k]) && c[k] <= expected) &&
    c.completed === expected && c.accepted + c.rejected === expected &&
    c.responded + c.unrespondedCooldowns === expected && c.accepted <= c.responded &&
    c.unrespondedCooldowns <= c.cooldowns && c.cooldowns + c.playerBusy <= c.rejected &&
    c.missing === 0 && c.failed === 0 && c.generatorOverload === 0 &&
    c.battleTextFallbacks === 0 && c.battlePngs <= c.accepted &&
    ['p50Ms','p95Ms','p99Ms'].every(k => finite(c[k])) &&
    c.p50Ms <= c.p95Ms && c.p95Ms <= c.p99Ms;
}
function validPhase(p, peak) {
  return isObject(p) && finite(p.seconds) && p.seconds > 0 && positive(p.samples) &&
    positive(p.peakBytes) && p.peakBytes <= peak && finite(p.serviceVcpu) &&
    positive(p.averageBytes) && p.averageBytes <= p.peakBytes;
}
function validApplication(a) {
  return isObject(a) && count(a.activePlayers) && count(a.collectors) && count(a.unhandled) &&
    isObject(a.heap) && positive(a.heap.rss);
}
function validAudit(a, r) {
  return isObject(a) && isObject(a.violations) && Object.keys(a.violations).length === 0 &&
    positive(r.players) && a.checkedPlayers === r.players && a.fences === 32 &&
    positive(a.receipts) && positive(a.battles) && a.battles <= a.receipts &&
    positive(a.scheduledOperations) && a.receipts <= a.scheduledOperations &&
    positive(a.expectedReceipts) && a.expectedReceipts <= a.receipts &&
    a.matchedReceipts === a.receipts && a.missingExpectedReceipts === 0 &&
    a.scheduledOperations === r.scheduledOperations &&
    a.expectedReceipts === r.expectedReceipts && digest(a.ledgerDigest);
}
function acceptance(report, config) {
  const r = isObject(report) ? report : {};
  const cfg = isObject(config) ? config : {};
  const phases = isObject(r.phases) ? r.phases : {};
  const requested = isObject(cfg.phases) ? cfg.phases : {};
  const failed = [];
  const add = (condition, code) => { if (condition) failed.push(code); };
  add(!hasExactPeak(r, cfg), 'exact-kernel-peak-required');
  add(r.worktreeModified !== false || r.harnessWorktreeModified !== false ||
    !sha(r.commit) || r.harnessCommit !== r.commit || r.finalCommit !== r.commit ||
    r.finalHarnessCommit !== r.harnessCommit || r.finalWorktreeModified !== false ||
    r.finalHarnessWorktreeModified !== false || !digest(r.scheduleDigest), 'unverified-worktree');
  add(!positive(r.peakBytes) || r.peakBytes >= thresholds.peak ||
    (count(r.kernelEvidence?.peakBytes) && r.kernelEvidence.peakBytes >= thresholds.peak), 'absolute-memory-limit');
  for (const [name, max] of [['idle',thresholds.idle],['normal',thresholds.normal],['sustained',thresholds.elevated]]) {
    add(!positive(phases[name]?.peakBytes) || phases[name].peakBytes >= max, name + '-memory');
  }
  add(!finite(phases.sustained?.serviceVcpu) || phases.sustained.serviceVcpu >= .06, 'sustained-cpu');
  const required = ['fixture','cold','idle','normal','sustained','burst','drain',...(cfg.faults ? ['faults'] : []),'shutdown','audit'];
  add(required.some(name => !validPhase(phases[name], r.peakBytes)), 'incomplete-phase-evidence');
  const measuredSeconds = required.reduce((sum,name) => sum + (finite(phases[name]?.seconds) ? phases[name].seconds : 0),0);
  add(cfg.kernel === true && !(r.kernelEvidence?.scopeChecks >= Math.ceil(measuredSeconds / 2)), 'incomplete-scope-coverage');
  add(Object.entries(defaults).some(([name, seconds]) =>
    requested[name] !== seconds || r.phasesRequested?.[name] !== seconds ||
    !finite(phases[name]?.seconds) || phases[name].seconds < seconds), 'measured-phase-duration');
  add(!finite(cfg.rate) || cfg.rate < 4 || cfg.rate > 5 ||
    r.targetRates?.sustained !== cfg.rate || cfg.normalRate !== .5 ||
    r.targetRates?.normal !== cfg.normalRate || r.players !== 192 ||
    !isObject(r.weights) || Object.keys(r.weights).length !== Object.keys(weights).length ||
    Object.entries(weights).some(([key,value]) => r.weights[key] !== value), 'short-or-nonstandard-run');
  const expected = { cold: 1, normal: Math.floor(defaults.normal * cfg.normalRate),
    sustained: Math.floor(defaults.sustained * cfg.rate), burst: 24 };
  add(!positive(phases.sustained?.commands?.attempted) ||
    phases.sustained.commands.attempted < 7200 || phases.sustained.commands.attempted > 9000 ||
    phases.sustained.commands.attempted !== expected.sustained, 'sustained-workload-count');
  add(Object.entries(expected).some(([name,n]) => !validCommands(phases[name]?.commands,n)), 'command-reliability');
  add(['normal','sustained','burst'].some(name => !finite(phases[name]?.commands?.p95Ms) ||
    phases[name].commands.p95Ms >= 2000), 'response-p95');
  add(phases.cold?.commands?.battlePngs !== 1, 'cold-png');
  const renders = r.latest?.renders;
  const totalPngs = ['cold','normal','sustained','burst'].reduce((n,k) => n + (phases[k]?.commands?.battlePngs ?? 0),0);
  add(!isObject(renders) || renders.maxActive !== 1 || !positive(renders.png) ||
    !count(renders.fallback) || (!cfg.faults && (renders.fallback !== 0 || renders.png !== totalPngs || r.renderDigestCount !== totalPngs || !digest(r.renderDigest))), 'canvas-concurrency-evidence');
  add(!validAudit(r.integrity,r), 'integrity');
  add(r.unexpectedExits !== 0 || r.latest?.unhandled !== 0, 'unexpected-exit-or-rejection');
  add(r.gracefulShutdown !== true, 'graceful-shutdown');
  add(!validApplication(phases.drain?.application) || phases.drain.application.activePlayers !== 0 ||
    phases.drain.application.collectors !== 0 || phases.drain.application.unhandled !== 0, 'undrained-operations-or-collectors');
  add(cfg.faults && (!isObject(r.faults?.checks) || faultNames.some(k => r.faults.checks[k] !== true) ||
    r.controlledRestarts !== 1), 'fault-recovery');
  add(!cfg.faults && r.controlledRestarts !== 0, 'unexpected-restart');
  add(r.failure != null, 'harness-failure');
  add(r.controller === 'python-stdlib-full-acceptance', 'full-controller-external-validation-required');
  add(cfg.memoryExperiment !== undefined || r.memoryExperiment !== undefined ||
    r.controller === 'python-stdlib-diagnostic' || r.controller === 'python-stdlib-qualification', 'diagnostic-memory-experiment');
  return { decision: failed.length ? 'NOT ACCEPTED' : 'PASSED', failed };
}
module.exports = { acceptance, validCommands, validPhase, validAudit, faultNames };
