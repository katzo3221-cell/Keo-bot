'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { traceStartup } = require('../utils/startupTrace');

test('startup trace reports pending and completed stages without exposing results', async () => {
  const events = [];
  let finish;
  const work = new Promise(resolve => { finish = resolve; });
  const result = traceStartup('discord.login', () => work, (...args) => events.push(args));
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], ['[Startup]', { stage: 'discord.login', status: 'begin' }]);
  finish('secret-token');
  assert.equal(await result, 'secret-token');
  assert.equal(events[1][1].status, 'complete');
  assert.ok(events[1][1].elapsedMs >= 0);
  assert.ok(!JSON.stringify(events).includes('secret-token'));
});

test('startup trace preserves failure and does not expose raw error details', async () => {
  const events = [];
  const original = new Error('mongodb://private-credential');
  await assert.rejects(traceStartup('zoo.init', () => { throw original; }, (...args) => events.push(args)), error => error === original);
  assert.deepEqual(events.map(event => event[1].status), ['begin', 'failed']);
  assert.ok(!JSON.stringify(events).includes('private-credential'));
});

test('startup trace identifies incomplete concurrent model initialization', async () => {
  const events = [];
  const log = (...args) => events.push(args);
  let finish;
  const slow = new Promise(resolve => { finish = resolve; });
  const all = Promise.all([
    traceStartup('zoo.model.Fast', () => Promise.resolve(1), log),
    traceStartup('zoo.model.Slow', () => slow, log),
  ]);
  await Promise.resolve();
  assert.equal(events.find(e => e[1].stage === 'zoo.model.Fast' && e[1].status === 'complete')?.[1].status, 'complete');
  assert.ok(!events.some(e => e[1].stage === 'zoo.model.Slow' && e[1].status === 'complete'));
  finish(2);
  assert.deepEqual(await all, [1, 2]);
});
