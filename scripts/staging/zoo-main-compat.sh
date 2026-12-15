#!/usr/bin/env bash
set -euo pipefail

if [[ "${1:-}" != --local-refs ]]; then
  git fetch --no-tags origin '+refs/heads/main:refs/remotes/origin/main'
fi
base=refs/remotes/origin/main
echo "Checking Zoo commit $(git rev-parse HEAD) against main $(git rev-parse "$base")"
merged_tree="$(git merge-tree --write-tree HEAD "$base")"
if [[ "$merged_tree" != "$(git rev-parse HEAD^{tree})" ]]; then
  echo 'Current main contains changes absent from the Zoo branch. Review these paths:' >&2
  git diff --stat HEAD "$merged_tree" >&2
  exit 1
fi
git diff --exit-code "$base" HEAD -- .github/workflows/quiz-check.yml 'commands/quiz/**' 'data/quiz*.js' \
  docs/quiz-v1.md 'test/quiz*.js' 'utils/quiz*.js'
