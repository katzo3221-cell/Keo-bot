'use strict';

// This matches scripts/start-zoo-v2.sh. Diagnostic variants deliberately
// isolate exactly one factor and cannot qualify for benchmark acceptance.
function botRuntime(experiment) {
  const standard = experiment === undefined;
  return {
    env: {
      ...(standard || experiment === 'arena2' ? { MALLOC_ARENA_MAX: '2' } : {}),
      ...(experiment === 'pool4' ? { KEO_PERF_EXPERIMENT_POOL4: '1' } : {}),
    },
    args: ['--max-old-space-size=128',
      '--max-semi-space-size=' + (standard || experiment === 'young2' ? '2' : '8')],
  };
}

module.exports = { botRuntime };
