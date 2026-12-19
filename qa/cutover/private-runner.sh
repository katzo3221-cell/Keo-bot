#!/usr/bin/env bash
# Use only on an owner-controlled private terminal; never CI.
set +x
set -euo pipefail
umask 077
if [[ $# != 2 || ! -t 0 || ! -t 1 ]]; then
  echo 'Usage: bash qa/cutover/private-runner.sh PHASE /private/workspace' >&2
  exit 1
fi
for key in CI GITHUB_ACTIONS RENDER RENDER_SERVICE_ID RENDER_GIT_COMMIT NODE_OPTIONS NODE_PATH NODE_EXTRA_CA_CERTS NODE_TLS_REJECT_UNAUTHORIZED SSL_CERT_FILE SSL_CERT_DIR LD_PRELOAD LD_LIBRARY_PATH MONGO_URI DISCORD_TOKEN ZOO_ADMIN_URI ZOO_MIGRATION_URI ZOO_SOURCE_URI; do
  if [[ -n "${!key:-}" ]]; then
    echo 'Unsafe inherited execution environment; use a clean private terminal.' >&2
    exit 1
  fi
done
case "$1" in preflight|prepare|apply|recover|checkpoint|activate) ;; *) exit 1 ;; esac
cd "$(dirname "$0")/../.."
[[ "$(node --version)" == v24.24.0 ]] || { echo 'Node v24.24.0 required.' >&2; exit 1; }
unset KEO_PRIVATE_URI
read -r -s -p 'Enter restricted MongoDB URI (hidden): ' KEO_PRIVATE_URI
printf '\n'
export KEO_PRIVATE_URI
exec node qa/cutover/private-runner.cjs "$1" "$2"
