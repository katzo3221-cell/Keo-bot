'use strict';

const { performance } = require('node:perf_hooks');

async function traceStartup(stage, work, log = console.info) {
  const started = performance.now();
  log('[Startup]', { stage, status: 'begin' });
  try {
    const result = await work();
    log('[Startup]', { stage, status: 'complete', elapsedMs: Math.round(performance.now() - started) });
    return result;
  } catch (error) {
    // Never log return values, connection strings, tokens or raw driver errors.
    log('[Startup]', { stage, status: 'failed', elapsedMs: Math.round(performance.now() - started) });
    throw error;
  }
}

module.exports = { traceStartup };
