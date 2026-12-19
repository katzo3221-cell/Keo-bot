# Revised Core cutover — owner-approved preparation, no execution

Policy: preserve every committed player's balance, inventory and data, recover
persisted payouts exactly once; interrupted unfinished games and uncommitted
rewards may be lost. Duplicate rewards remain forbidden. This is a separate
path; the older strict drain planner remains fail-closed and is not evidence
that drain or a bridge ticket exists. No fake completion evidence.

## Before downtime (hard prerequisites)
- Pin main edae20c97594b56671b1b0b0835e567246f64ac5 and candidate
  d99e850c62f19370808002e56fcad10ddd8cfc69. Confirm Auto Deploy off on old service
  srv-dbu20qsipgvc73afv2d0 and staging suspended.
- Confirm encrypted preliminary backup privately retained and passphrase
  available; verify fresh B0 path, restore tooling and private artifact storage.
- Prepare a trusted private administrative runner; authenticate its effective
  scoped role against Keo/test only. No production-write credential in public
  Actions, chat, logs, or evidence files. Local scope rehearsal is not Atlas
  authorization. Establish the B0-bound Mines recovery invocation before stop.
- Identify the actual legacy database principal privately; confirm no other
  applications depend on it. Plan approved credential retirement/rotation and
  new scoped runtime identity. Keep old service suspended throughout.
- Confirm free workspace capacity, replacement service secret entry, and
  configuration. New service creation immediately deploys even with Auto
  Deploy disabled. Do not create it with production credentials before activation.
- Separate approval required for production downtime, credentials, writes and
  activation. Do not enter downtime unless the remaining steps are executable.

## Ordered cutover (requires future authorization)
1. Announce maintenance, warn of unfinished game cancellation. Suspend old
   service; verify suspended status, no pending deployment/instance, no other
   live bot; independently exclude every database writer. No resume of old
   service. Retire old database credential and verify access rejection, and
   rotate bot token if approved; do not assume credential rotation alone
   terminates existing sessions. Confirm no late writes before B0.
2. Create a fresh majority/snapshot raw BSON encrypted B0 after isolation.
   Verify integrity and restore privately. Store private per-user balances,
   identities and pending Mines records. Reject unsafe integers or ambiguous
   pending/settlement IDs. Existing preliminary backup is NOT B0.
3. Run exact candidate read-only zoo-migrate.js and full preservation audit on
   B0, including per-species ownership and gear; no unresolved discrepancies.
4. With separate approval and private scoped admin URI, prepare paused marker
   (33 documents), apply migration and verify rerun has zero writes. Compare
   actual migrated snapshot against B0 via coin-conservation.cjs migration-only.
5. Recover each persisted Mines round from verified B0 in a paused fenced
   transaction using reviewed mines-recovery.cjs primitive in trusted runner.
   Exact prior balance, identity, round ID and payout must match; no guessed
   credits. Retain lastMinesSettlement receipt, clear pending round. Replay
   must not credit again. Compare final users snapshot with B0 using
   coin-conservation.cjs mines-recovered. Preserve non-user collections,
   indexes, canonical Zoo state and all other legacy fields; validate escrow
   references and any other persisted liabilities. Ambiguous cases halt.
6. Capture encrypted B1 and paused candidate checkpoint AFTER recovery;
   verify restore, current source match, all legacy data and receipt
   conservation. No arbitrary account adjustments.
7. With explicit activation authorization and old writer exclusion rechecked,
   activate exact checkpoint. Do not start until marker is active and matching.
8. Create replacement Render web service using verified branch
   integration/zoo-v2-production, Auto Deploy OFF, one instance, Oregon,
   Node 24.24.0; check remaining workspace hours first. Use build and start
   guards (below) so a different commit cannot start even if branch changes.
   Do not resume the old service or staging. Enter secrets directly in
   dashboard; no secret values in QA branch. Existing HTTP URL will change;
   update health monitor only after approval.
9. Verify exact deployed commit, active matching marker, gated config,
   receipts, balances and persisted payouts; hosted resource thresholds
   remain unverified. If failure, stop candidate and retain authoritative
   data. Never roll back by resuming legacy after migration/activation.

## Replacement configuration (not applied)
Build: test "$RENDER_GIT_COMMIT" = d99e850c62f19370808002e56fcad10ddd8cfc69 && npm ci
Start: test "$RENDER_GIT_COMMIT" = d99e850c62f19370808002e56fcad10ddd8cfc69 && exec bash scripts/start-zoo-v2.sh
Health path: /
NODE_VERSION=24.24.0
ZOO_V2_ENABLED=1
ZOO_V2_TRADING=0
ZOO_V2_FINAL=0
ZOO_V2_RANKED=0
ZOO_V2_BOSS=0
ZOO_V2_TOURNAMENT=0
ZOO_CUTOVER_ID=actual activated marker (never a placeholder at launch)
MONGO_URI=approved scoped runtime connection (private)
DISCORD_TOKEN=approved current bot token (private)
OWNER_ID=existing owner IDs (private)
No Unique season initialization. Trading/Quiz manual acceptance remain
skipped; hosted performance remains unverified, not passed. RAM strictly
below 300000000 bytes; sustained CPU below 40 percent of allocated CPU.

## Offline checks
node qa/cutover/coin-conservation.cjs /private/B0 /private/migrated migration-only
node qa/cutover/coin-conservation.cjs /private/B0 /private/B1 mines-recovered
The offline checker verifies users.bson checksum and typed legacy fields;
it is not the full backup/restore or canonical Zoo conservation audit.
Recovery module is an exported primitive, not an approved production CLI.
