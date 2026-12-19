# Keo production backup / restoration runbook

## Scope and safety

Source: Atlas Keo / test; pinned candidate d99e850c62f19370808002e56fcad10ddd8cfc69.
The live snapshot is a preliminary backup, not B0. No service stop, migration,
restore, cutover or production write is authorized by this workflow.

The backup runner uses the existing restricted read account and rechecks TLS,
replica-set identity and effective privileges before reading documents. All
collection documents are read as raw BSON in one MongoDB snapshot session.
Collection/index catalog metadata is checked before and after (not itself in
the snapshot). Unexpected collection types/names, snapshot errors, count or
hash mismatches fail closed. The 64 MiB cap is a QA-runner guard, not a
production performance measurement. Users/roles, IP allowlists, cluster
configuration and external secrets are not part of this logical database
backup.

## Archive

The encrypted artifact contains a gzip tar with one directory named dump,
with per-collection .bson and .metadata.json files, catalog.ejson and
manifest.json. The raw BSON is preserved; the metadata is Database Tools
shaped and must be compatibility-tested before claiming a verified restore.
The existing QA encryption helper applies scrypt (random salt) and AES-256-GCM
(random nonce), verifies the decrypt round trip before artifact upload, and
does not upload plaintext. The public repository artifact is ciphertext only;
download it promptly to an owner-controlled private encrypted store. The
existing high-entropy report passphrase is reused with an independent salt
and nonce; never place the passphrase in source, chat or command history.

## Offline verification (trusted machine only)

Download the original encrypted artifact ZIP; verify its SHA-256 against
GitHub artifact metadata, extract backup.enc and verify the ciphertext SHA-256
against the accompanying checksum. Obtain qa/production-preflight-report.cjs
from this reviewed branch, verify its blob SHA before running. Supply the
existing passphrase through a secure local environment variable named
ZOO_PREFLIGHT_REPORT_PASSPHRASE, not a command-line literal.

Use a new private directory (umask 077). Run:
    node qa/production-preflight-report.cjs decrypt backup.enc backup.tar.gz
    tar -tzf backup.tar.gz
    tar -xzf backup.tar.gz
Check that all paths are the expected dump/ entries, no traversal or links,
and verify each BSON/metadata SHA-256, byte length and BSON document count
against manifest.json; verify catalog.ejson checksum. Keep plaintext off
shared systems and securely remove local plaintext when finished.

## Restoration rehearsal — separate authorization required

Use a new disposable MongoDB replica set with compatible server major version
and MongoDB Database Tools. No production credentials, routes, bot startup,
or staging reset. Verify target identity, an allowlisted disposable endpoint,
a fresh empty destination database, and capacity before any write. Abort if
source and destination are the same cluster or destination already exists.
Do not use --drop, --oplogReplay, --preserveUUID, or a production URI.

First dry-run/validate Database Tools metadata handling. Arrange dump files
under a temporary dump/test directory, excluding manifest.json and
catalog.ejson from the Database Tools directory. Planned invocation:
    mongorestore --uri "$ISOLATED_RESTORE_URI" --nsInclude 'test.*' \
      --nsFrom 'test.*' --nsTo 'keo_restore_rehearsal.*' \
      --stopOnError --dir "$PRIVATE_DIR/mongo-dump"
This is a proposed command, not a verified restore. If metadata incompatibility
occurs, stop; use a reviewed native BSON restore adapter preserving typed
collection options and index specifications, then repeat on a new empty
target. Do not silently skip indexes or validation.

Compare every restored collection's counts, BSON-typed document content
(in stable _id order, noting server field-order normalization), options,
index keys/order/options and hashes against the manifest and catalog.
UUIDs can differ on a logical restore; record that difference explicitly.
Re-run the pinned migration projection on the isolated restored copy and
verify worms, gear raw durability, balance, ownership, discovery metadata,
claimed rewards, archives and quarantine. Check all receipt collections,
escrow/Unique instance references and card-game settlements when populated.
Test replay/idempotency and compatible rollback on isolated synthetic data,
not on live production. No release approval from backup checks alone.

## Cutover backups and rollback

B0: only after verified drain of every legacy writer and before cutover marker
creation/migration. Repeat backup and restore verification; reconcile final
snapshot, as the live preliminary backup can be stale.
B1: paused migrated source, final conservation verified; run candidate
checkpoint and verify restore before activation.
B2: if rollback needed after activation, pause all writers and capture the
latest authoritative V2 checkpoint. Preserve all settled progress, receipts,
escrow, Unique ownership, equipment archives and quarantine. Never restore
B0 over a database with newer committed transactions. Candidate
activateRestored requires an atomic same-client/cluster handoff; cross-cluster
restoration alone does not authorize activation. Obtain separate approval
for every production write, restore, deployment and gate change.
