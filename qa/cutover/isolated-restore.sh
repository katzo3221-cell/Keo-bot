#!/usr/bin/env bash
# No credentials or production URI accepted. Only restores to a new
# disconnected, unlpublished Docker fixture. Never touches an existing DB.
set +x
set -euo pipefail
umask 077
[[ $# = 2 && "$1" = /* && "$2" = /* ]]
source_dir="$1"
work="$2"
[[ "$(stat -c '%a' "$source_dir")" = 700 && "$(stat -c '%a' "$work")" = 700 ]]
[[ ! -L "$source_dir" && ! -L "$work" ]]
root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"
[[ "$(node --version)" = v24.24.0 ]]
# Validate source files including hash, typed BSON and metadata before copy.
tmp="$(mktemp -d "$work/restore-check.XXXXXXXX")"
name="keo-restore-$(basename "$tmp" | tr '[:upper:]' '[:lower:]')"
container=""
cleanup() {
  if [[ -n "$container" ]]; then
    if [[ "$(docker inspect --format '{{index .Config.Labels "keo.isolated.restore"}}' "$container" 2>/dev/null)" = "$name" ]]; then
      docker rm -fv "$container" >/dev/null
    else
      echo "Restore fixture cleanup requires review." >&2
      return 1
    fi
  fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
mkdir -m 700 "$tmp/input" "$tmp/input/test" "$tmp/comparison"
node - "$source_dir" "$tmp/input/test" "$tmp/comparison" <<'NODE'
const fs=require('node:fs'),path=require('node:path');
const {verify}=require('./qa/cutover/verify-restored-dump.cjs');
const {readPrivate}=require('./qa/cutover/private-snapshot.cjs');
const [src,dest,compare]=process.argv.slice(2);
const m=JSON.parse(readPrivate(path.join(src,'manifest.json')));
for(const c of m.collections){
  if(!/^[a-zA-Z0-9_-]+$/.test(c.name))throw Error('invalid-name');
  for(const suffix of ['.bson','.metadata.json']){
    const name=c.name+suffix,bytes=readPrivate(path.join(src,name));
    for(const dir of [dest,compare])fs.writeFileSync(path.join(dir,name),bytes,{mode:0o600,flag:'wx'});
  }
}
verify(src,compare);
NODE
# Use local image only, no registry pull here; no published port or network.
container="$(docker run -d --pull never --network none --name "$name" --label "keo.isolated.restore=$name" mongo:8.0.40 --bind_ip 127.0.0.1 --setParameter ttlMonitorEnabled=false)"
[[ "$(docker inspect --format '{{.HostConfig.NetworkMode}}' "$container")" = none ]]
[[ "$(docker inspect --format '{{len .HostConfig.PortBindings}}' "$container")" = 0 ]]
ready=0
for n in $(seq 1 45); do
  if docker exec "$container" mongosh --quiet --host 127.0.0.1 --eval 'if (!db.adminCommand({ping:1}).ok) quit(1); if(db.version()!=="8.0.40")quit(2)' >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[[ "$ready" = 1 ]]
docker exec "$container" mongosh --quiet --host 127.0.0.1 --eval 'if(db.adminCommand({listDatabases:1,nameOnly:true}).databases.some(d=>d.name==="keo_restore_verify"))quit(1)' >/dev/null
docker cp "$tmp/input/." "$container:/tmp/keo-restore-input"
docker exec "$container" mongorestore --host 127.0.0.1:27017 --nsInclude 'test.*' --nsFrom 'test.*' --nsTo 'keo_restore_verify.*' --stopOnError --dir /tmp/keo-restore-input >"$tmp/restore.log" 2>&1
docker exec "$container" mongodump --host 127.0.0.1:27017 --db keo_restore_verify --out /tmp/keo-restore-output >"$tmp/dump.log" 2>&1
mkdir -m 700 "$tmp/restored"
docker cp "$container:/tmp/keo-restore-output/keo_restore_verify/." "$tmp/restored"
chmod 600 "$tmp/restored/"*
node qa/cutover/verify-restored-dump.cjs "$source_dir" "$tmp/restored"
cleanup
trap - EXIT
echo 'KEO_ISOLATED_RESTORE_PASS'
