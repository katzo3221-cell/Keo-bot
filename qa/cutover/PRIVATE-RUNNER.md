# Trusted private runner preparation — NOT production authorization

This is a phase-by-phase launcher for an owner-controlled, private terminal.
No server, database user, production credential, deployment, or backup is
created by this preparation. The QA branch carries only code and synthetic
fixtures. Production runner must not be invoked on public GitHub Actions,
Render or a shared shell. CI calls internal functions against localhost only.
A trusted host must be independently selected and read-only connectivity,
Node 24.24.0, Git, storage and permissions verified before downtime. Android
Termux compatibility is not established; a trusted Linux/macOS computer
with the pinned runtime is the preferred option.

## Private workspace
Clone the repository on the trusted host, check out the final verified
runner revision in detached mode, inspect the source and lockfile and run
npm ci --ignore-scripts. The runner rejects runtime source changes relative
to candidate d99e850, dirty checkout, inherited runtime credentials, unsafe
URI/TLS options and mismatched authenticated roles. Keep the repository
separate from the encrypted, owner-only working directory (mode 0700).
Use a trusted host, encrypted local storage, private backups and file
permissions 0600. Never place secret values or player data in the repository,
chat, command line, public CI logs or shared storage.

No write account is provisioned. Proposed principal is
keo_zoo_cutover_rw, scoped to Keo/test readWrite ONLY; verify actual Atlas
privileges and TLS identity. Existing read-only principal is
keo_zoo_preflight_ro. The built-in readWrite role includes operations not
used by the runner; it is database-scoped, not a custom minimal-action role.
Do not use atlasAdmin credentials. Provision/retire credentials only after
separate approval. The runner refuses any unknown effective privilege or
resource outside its target. Strict identity may reject Atlas even if the
local replica succeeds; investigate rather than bypass.

## Operator sequence
Do not enter downtime until the private host, scoped identity, backups,
full audit, replacement runtime credentials and exact candidate launch
procedure are executable. Before final B0 the old service must be suspended,
old writer restart prevented, all other writers excluded, and any late
committed operations resolved. Interrupted unfinished games are accepted,
not lost committed coins or duplicate rewards.

Private workspace contents:
- B0/manifest.json, catalog.ejson, raw BSON and metadata files from final
  encrypted backup. B0.enc is the actual matching encrypted payload.
- B1/ same format after migration and payout recovery; B1.enc.
- One phase.approval.json per phase (use private-approval.example.json as
  a template, never synthetic values as evidence).
- B1-checkpoint.json created by checkpoint phase; exclusive create.
- phase.result.json and runner.lock generated locally.

Approval files attest independently verified isolation, backup restoration,
full conservation audit, owner approval and exact revisions; they are not
cryptographic proof or a substitute for external verification. Their SHA256
is shown on the terminal and the operator must type the exact phase and
digest after owner authorization. Expiry is at most one hour. The runner
does not contact Render, check the actual old credential revocation, decrypt
backup ciphertext or independently verify restore evidence; those are
hard prerequisites. It checks raw BSON, metadata and ciphertext hashes
against the private evidence and compares live snapshots to the baseline.
A completed phase has a private receipt; failed or uncertain phases retain
the lock and stop. Never reset it blindly or rerun a failed write automatically.
A filesystem lock protects only one workspace, not independent processes;
the operator must maintain exclusive administrative access.

Run one approved phase at a time:
  bash qa/cutover/private-runner.sh preflight /private/workspace
  bash qa/cutover/private-runner.sh prepare /private/workspace
  bash qa/cutover/private-runner.sh apply /private/workspace
  bash qa/cutover/private-runner.sh recover /private/workspace
  bash qa/cutover/private-runner.sh checkpoint /private/workspace
  bash qa/cutover/private-runner.sh activate /private/workspace

The launcher prompts for the URI without displaying it. It is held in
process environment/memory only on the trusted terminal; subprocesses
receive only required migration variables. Do not run shell tracing.
Use read-only account for preflight; restricted writer for later phases.
No automatic deployment. Separate owner approval for each write phase,
fresh evidence, final B0 audit, and B1 restore/checkpoint verification
before activation. This path supersedes the strict drain requirement only
for owner-accepted interrupted unfinished games. It preserves committed
data and exact persisted Mines payout entitlement. Existing non-user
collections, legacy fields and Zoo projection must match; unexpected
changes or TTL expiration stop the run for review. Do not disable TTL
or alter records automatically to get a pass.

The isolated rehearsal verifies actual driver roles, phase logic, synthetic
raw snapshots, payout replay and activation. It uses a fake ciphertext
placeholder to test digest binding, not real encryption/restore; the
existing backup/restore procedure is still mandatory. The interactive
terminal, actual Atlas role and production host have not been qualified.
