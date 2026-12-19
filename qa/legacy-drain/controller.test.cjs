'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createDrainController } = require('./controller.cjs');

test('admission closes atomically and never reopens', async () => {
  const d = createDrainController({ id: 'test', clock: () => 123 });
  const cmd = d.admit('command');
  assert.ok(cmd);
  assert.equal(d.closeAdmission().closedAt, 123);
  for (const k of ['command','interaction','game','settlement','background','database'])
    assert.equal(d.admit(k), null);
  assert.equal(cmd.finish(), true);
  assert.equal((await d.waitForDrain()).ok, true);
  assert.equal(d.snapshot().phase, 'drained');
  assert.equal(d.closeAdmission().phase, 'drained');
  assert.equal(d.admit('command'), null);
});

test('a live operation can register continuation after closure', async () => {
  const d = createDrainController();
  const cmd = d.admit('command');
  d.closeAdmission();
  const settlement = cmd.child('settlement');
  assert.ok(settlement);
  const db = settlement.child('database');
  cmd.finish();
  settlement.finish();
  assert.equal(cmd.child('game'), null);
  assert.equal(d.snapshot().pending, 3);
  const notReady = await d.waitForDrain({ timeoutMs: 0 });
  assert.equal(notReady.ok, false);
  assert.equal(notReady.reason, 'pending-operations');
  db.finish();
  assert.equal((await d.waitForDrain()).pending, 0);
});

test('timeout never converts an incomplete drain into success', async () => {
  const d = createDrainController();
  const task = d.admit('background');
  d.closeAdmission();
  const result = await d.waitForDrain({ timeoutMs: 5, pollMs: 1 });
  assert.equal(result.ok, false);
  assert.equal(result.phase, 'closing');
  assert.equal(result.pending, 1);
  task.finish();
  assert.equal((await d.waitForDrain()).ok, true);
});

test('uncertain commit permanently blocks this drain witness', async () => {
  const d = createDrainController();
  const root = d.admit('game');
  const child = root.child('settlement');
  d.closeAdmission();
  root.finish();
  assert.equal(child.finish({ uncertain: true }), true);
  assert.equal(child.finish(), false);
  const result = await d.waitForDrain();
  assert.equal(result.pending, 0);
  assert.equal(result.failures, 1);
  assert.equal(result.reason, 'uncertain-operation');
  assert.equal(result.ok, false);
  assert.equal((await d.waitForDrain()).ok, false);
});

test('abort, invalid settings and early wait fail closed', async () => {
  const d = createDrainController();
  await assert.rejects(d.waitForDrain(), /admission-not-closed/);
  assert.throws(() => d.admit('untracked-kind'), /unknown-writer-kind/);
  d.closeAdmission();
  await assert.rejects(d.waitForDrain({ timeoutMs: -1 }), /invalid-drain-timeout/);
  const signal = AbortSignal.abort();
  assert.equal((await d.waitForDrain({ signal })).reason, 'aborted');
  assert.equal(d.snapshot().phase, 'closing');
});

test('independent interaction and background work are counted', async () => {
  const d = createDrainController();
  const i = d.admit('interaction'), b = d.admit('background');
  d.closeAdmission();
  i.finish();
  assert.equal(d.snapshot().counts.background, 1);
  assert.equal((await d.waitForDrain({ timeoutMs: 0 })).ok, false);
  b.finish();
  assert.equal((await d.waitForDrain()).ok, true);
});
