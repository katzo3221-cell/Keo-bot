#!/usr/bin/env bash
# Candidate Linux runtime entry point. No release gates or credentials are set.
set -euo pipefail
cd "$(dirname "$0")/.."
exec env MALLOC_ARENA_MAX=2 node --max-old-space-size=128 --max-semi-space-size=2 index.js
