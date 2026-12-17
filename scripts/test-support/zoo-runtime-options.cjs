'use strict';

// This matches scripts/start-zoo-v2.sh. Diagnostic variants deliberately
// isolate exactly one factor and cannot qualify for benchmark acceptance.
function botRuntime(experiment) {
  const standard = experiment === undefined || ['stat-legacy','stat-compact','release-cache','release-cache-gc','controller-jitless','mapping-profile'].includes(experiment);
  return {
    env: {
      ...(standard || experiment === 'arena2' ? { MALLOC_ARENA_MAX: '2' } : {}),
      ...(experiment === 'pool4' ? { KEO_PERF_EXPERIMENT_POOL4: '1' } : {}),
      ...(['release-cache','release-cache-gc'].includes(experiment) ? { KEO_PERF_RELEASE_CACHE: experiment } : {}),
    },
    args: ['--max-old-space-size=128',
      '--max-semi-space-size=' + (standard || experiment === 'young2' ? '2' : '8'),
      ...(experiment === 'release-cache-gc' ? ['--expose-gc'] : [])],
  };
}

module.exports = { botRuntime };
