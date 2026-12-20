#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
[[ -t 0 && -t 1 ]]
[[ "$(node --version)" = v24.24.0 ]]
if pgrep -f '[p]rivate-runner.cjs|[n]ode qa/cutover/refresh-activation.cjs' >/dev/null; then
  echo 'Active runner detected; stopped.'
  exit 1
fi
trap 'echo "Release stopped. Preserve all files and locks; do not retry blindly." >&2' ERR
IFS= read -r -s -p 'Read-only MongoDB password: ' pw
printf '\n'
node qa/cutover/refresh-activation.cjs reconcile 3<<<"$pw"
unset pw
IFS= read -r -s -p 'Migration account password: ' pw
printf '\n'
node qa/cutover/refresh-activation.cjs checkpoint 3<<<"$pw"
unset pw
bash qa/cutover/final-backup.sh B1
IFS= read -r -s -p 'Read-only MongoDB password: ' pw
printf '\n'
node qa/cutover/verify-b1.cjs 3<<<"$pw"
unset pw
echo 'Download refreshed B1.enc; keep original and refreshed backups separately.'
read -r -p 'After saving refreshed encrypted backup and passphrase, type SAVED B1: ' answer
[[ "$answer" = 'SAVED B1' ]]
IFS= read -r -s -p 'Migration account password: ' pw
printf '\n'
node qa/cutover/refresh-activation.cjs activate 3<<<"$pw"
unset pw
