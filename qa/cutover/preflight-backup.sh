#!/usr/bin/env bash
# Read-only live-data backup rehearsal. This R0 is NOT the final B0 cutover
# baseline; B0 must be captured again after all writers are excluded.
set +x
set -euo pipefail
umask 077
[[ -t 0 && -t 1 && $# = 0 ]]
root="$(cd "$(dirname "$0")/../.." && pwd)"
work="$HOME/keo-private"
candidate="$HOME/keo-cutover-candidate"
tools="$work/tools"
cd "$root"
[[ "$(node --version)" = v24.24.0 ]]
[[ "$(stat -c '%a' "$work")" = 700 && ! -L "$work" ]]
[[ "$(git -C "$candidate" rev-parse HEAD)" = d99e850c62f19370808002e56fcad10ddd8cfc69 ]]
[[ -z "$(git -C "$candidate" status --porcelain)" ]]
[[ "$(git hash-object "$tools/production-backup.cjs")" = 4ce204b6781a58efb47ca28287d9986b8a469055 ]]
[[ "$(git hash-object "$tools/encryption.cjs")" = f99624503302309d1ced63fe6f43411d2b0defd2 ]]
node -e "require('./qa/cutover/private-runner.cjs').rejectUnsafeHost()"
[[ ! -e "$work/R0" && ! -e "$work/R0.enc" && ! -e "$work/R0.restore.json" && ! -e "$work/R0.audit.json" ]]
tmp="$(mktemp -d "$work/backup-R0.XXXXXXXX")"
trap 'echo "R0 attempt stopped; retain and review private temporary files before retrying." >&2' ERR
mkdir -m 700 "$tmp/dump"
IFS= read -r -s -p 'Read-only keo_zoo_preflight_ro password: ' pw
printf '\n'
uri="$(node 3<<<"$pw" -e 'const p=require("./qa/cutover/private-policy.cjs").prod;const pw=require("node:fs").readFileSync(3,"utf8").replace(/\n$/,"");process.stdout.write("mongodb://"+p.reader+":"+encodeURIComponent(pw)+"@"+p.hosts.join(",")+"/"+p.db+"?authSource=admin&replicaSet="+p.set+"&tls=true")')"
unset pw
ZOO_MIGRATION_URI="$uri" ZOO_MIGRATION_DB=test BACKUP_DIR="$tmp/dump" node "$tools/production-backup.cjs" "$candidate"
unset uri
tar -C "$tmp" -czf "$tmp/backup.tar.gz" dump
IFS= read -r -s -p 'Private R0 backup passphrase (32+ characters): ' pass
printf '\n'
ZOO_PREFLIGHT_REPORT_PASSPHRASE="$pass" node "$tools/encryption.cjs" encrypt "$tmp/backup.tar.gz" "$tmp/backup.enc"
ZOO_PREFLIGHT_REPORT_PASSPHRASE="$pass" node "$tools/encryption.cjs" decrypt "$tmp/backup.enc" "$tmp/roundtrip.tar.gz"
unset pass
cmp -s "$tmp/backup.tar.gz" "$tmp/roundtrip.tar.gz"
rm -f "$tmp/backup.tar.gz" "$tmp/roundtrip.tar.gz"
mv -n "$tmp/backup.enc" "$work/R0.enc"
[[ ! -e "$tmp/backup.enc" ]]
bash qa/cutover/isolated-restore.sh "$tmp/dump" "$work"
mv -n "$tmp/dump" "$work/R0"
[[ ! -e "$tmp/dump" ]]
rmdir "$tmp"
node - "$work" <<'NODE'
const fs=require('node:fs'),path=require('node:path');
const {hash}=require('./qa/cutover/private-policy.cjs');
const {loadBackup}=require('./qa/cutover/private-snapshot.cjs');
const work=process.argv[2],dir=path.join(work,'R0'),enc=path.join(work,'R0.enc');
const m=hash(fs.readFileSync(path.join(dir,'manifest.json'))),e=hash(fs.readFileSync(enc));
loadBackup(dir,m,e,enc);
const receipt={phase:'R0',manifestSha256:m,encryptedSha256:e,isolatedRestoreVerified:true,encryptionRoundtripVerified:true,cutoverBaseline:false};
fs.writeFileSync(path.join(work,'R0.restore.json'),JSON.stringify(receipt,null,2)+'\n',{mode:0o600,flag:'wx'});
console.log('KEO_R0_RESTORE_RECEIPT '+JSON.stringify(receipt));
NODE
node qa/cutover/offline-b0-audit.cjs "$work" R0
echo 'KEO_R0_READ_ONLY_REHEARSAL_PASS'
