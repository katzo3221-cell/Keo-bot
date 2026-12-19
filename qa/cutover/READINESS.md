# Initial handover and secure administrative cutover preparation

Status: HOLD. This document and the offline plan checker confer no execution permission.

## Pinned source

Legacy live: edae20c97594b56671b1b0b0835e567246f64ac5
Bridge QA: ebfa9288b0b69d56679e6c8a657bbb6092e5f4fa
Zoo V2: d99e850c62f19370808002e56fcad10ddd8cfc69
Render service: srv-dbu20qsipgvc73afv2d0 (Free, Auto Deploy off)
Atlas source: Keo / test. Existing preflight principal is read-only.

## Initial handover — hard stop

The running legacy process predates the bridge. It has no global admission switch,
complete drain witness, or shutdown handler. Render Free does not offer service
shell/SSH; Atlas Free lacks currentOp/listSessions aggregation stages. A quiet
log, a stable snapshot, Discord maintenance announcement, or a timeout is not
proof that asynchronous collectors and in-flight writes have reached terminal
outcomes. A rolling deploy can overlap old/new Discord gateway clients.
Never use bridge installation itself as proof of the old process's drain.

Before approval of the initial handover, obtain a platform-supported method
to close ingress for ALL guilds/channels/interactions, identify every writer,
and independently verify terminal outcomes of already-admitted operations.
A change to hosting/access or a different migration architecture requires
separate owner approval; neither is assumed to solve drain by itself.
If this evidence cannot be produced, remain on legacy, do not suspend or deploy,
and escalate the unresolved safety requirement. No exception to zero committed
data loss or duplicate rewards is implied.

The revised bridge implements a one-use majority-acknowledged writer ticket;
50/50 isolated tests passed in run 50450187427. It excludes cooperating bridge
instances only. It cannot fence the currently running old process or the
approved V2 candidate. Require an actual sealed ticket and independent writer
exclusion before B0. Inventory confirmation does not establish terminal
outcomes or rule out other database writers.
Do not rely on a suspended Free service resuming the desired build.
Exact-SHA manual deployment is supported by Render, but deployment on a
suspended service may be rejected and resume can restart the previous build.
The safe sequence remains unqualified until a supported, non-production
rehearsal proves old-writer exclusion, restart safety, and the exact startup SHA.

## Secure execution prerequisites

Use an owner-controlled trusted execution environment with private local
storage, a pinned clean candidate checkout, and reviewed dependencies.
Do not use a public QA workflow with production write credentials. Provisioning
a temporary dedicated Atlas principal restricted to Keo/test requires a
separate authorization; readWrite on test is a candidate scope, not an
approved privilege specification. Verify effective permissions against the
actual CLI actions (read/list, insert, update, transactional commands and
collection creation if required); refuse excess privileges. Do not reuse
atlasAdmin accounts or the bot credential. No secret values in commands,
shell history, logs, artifacts or evidence JSON. Inject credentials via a
trusted local secret mechanism; verify TLS, replica-set and database identity.
Confirm current approved revision, owner-approved phase, evidence digest,
writer exclusion and freshness immediately before each command. A separate
execution wrapper and its authentication path still need review and testing.

## Phase-specific plan (NOT executed)

1. Close admission and verify all writers stopped or durably incapable of
   writing; confirm no new legacy writer can restart. Capture encrypted B0
   from that final source, checksum and isolated restore, and reconcile
   raw BSON, indexes, all users, balances, ownership and persisted rounds.
   Bind all subsequent audits to this B0 manifest hash.
2. Read-only preflight: set ZOO_MIGRATION_DB=test and inject the verified
   read-only ZOO_MIGRATION_URI. Run node scripts/zoo-migrate.js
   Capture rows privately; zero unresolved conservation issues required.
3. Separate write authorization: set ZOO_ADMIN_DB=test, inject the reviewed
   temporary ZOO_ADMIN_URI. Run node scripts/zoo-cutover.js prepare
   Record actual marker ID, phase paused, generation 1 and 32 fences.
4. Separate apply authorization: use the verified restricted write URI as
   ZOO_MIGRATION_URI with ZOO_MIGRATION_DB=test. Run
   node scripts/zoo-migrate.js --apply
   Verify actual committed conservation and zero remaining projected changes.
   A dry run reports written=0 by design; that alone is NOT idempotency.
   Inspect row changed flags; any approved reapply must be separately gated.
5. Under paused marker, run node scripts/zoo-cutover.js checkpoint B1-checkpoint.json
   using ZOO_ADMIN_URI / ZOO_ADMIN_DB. Capture encrypted B1, verify restore
   and compare authoritative current source against checkpoint. Keep file
   private; bind approval to exact marker, generation and checkpoint hash.
6. Separate activation approval: node scripts/zoo-cutover.js activate B1-checkpoint.json
   Do not activate until exact candidate startup and legacy restart exclusion
   are proven. Configure Core-only flags and the actual marker ID:
   ZOO_V2_ENABLED=1; ZOO_V2_TRADING=0; ZOO_V2_FINAL=0;
   ZOO_V2_RANKED=0; ZOO_V2_BOSS=0; ZOO_V2_TOURNAMENT=0;
   ZOO_CUTOVER_ID=<actual marker id>. Do not initialize Unique season.
   Match runtime options in scripts/start-zoo-v2.sh; hosted parity unverified.
   Deploy only exact candidate after separate deployment approval.
7. Verify health, transactions, receipt uniqueness, escrow integrity and
   resource limits. Preserve latest committed V2 state if rollback is needed.
   Never resume unfenced legacy code after marker/migration. Compatible rollback
   uses latest paused checkpoint; activate-restored requires same client/cluster.

## Offline evidence checker

node qa/cutover/plan.cjs preflight evidence.json

No credentials, connection or process execution. Exit 2 is blocked; exit 0
only indicates required evidence fields are present, not authenticity, approval,
or actual readiness. Synthetic evidence must never be reused for production.

## Restricted role rehearsal

qa/cutover/local-admin-scope.cjs is local-only and accepts no production URI.
It exercises the pinned CLI with synthetic authenticated read and readWrite
principals restricted to a disposable database, checks out-of-scope access
rejection, and verifies prepare/apply/checkpoint/activate. This does not
establish Atlas effective privileges or authorize provisioning. A trusted
owner-controlled host and fresh target authentication must still be verified.
