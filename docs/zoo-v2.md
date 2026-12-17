# Zoo V2

## Repository audit

Base is GitHub main at `45fbc3b`. The Zoo feature branch includes the two reviewed player-authorization commits from PR #1. Quiz, betting limits, and matchmaking outside Zoo retain their existing command paths.

- V1 stores animal quantities under Burmese display names, discoveries as IDs, gear as active aliases plus used durability and stored item quantities, and teams as species IDs. V1 resets `huntCount` for AMV. It cannot prove historical lifetime hunts or ordinary roll counts.
- Existing commands reuse the Zoo, inventory, equipment, shop, crate, collection, and battle aliases. The staged registry retains those aliases. Non-equipment ring purchases still use the existing shop.
- Historical Pray and Curse stacks are permanent on the V1 path. The V2 path applies the approved rolling 24-hour window without deleting stored event history.
- The supplied catalog contains 170 records and 340 distinct skill names. Role counts across all species are A 30, T 42, S 32, H 36, B 30. The supplied static and animated asset counts agree with the classifications when Legacy species use their original ranks. Final sprite files and Discord emoji IDs are pending.

## Deterministic battle rules

- Rounds start at one. Expired buffs are ignored by stats calculations. Living units take poison then burn ticks at the start of each round. Each tick consumes one duration and damage bypasses shields. All units tick before checking for a team wipe.
- Apply a lethal hit and the one-time revive immediately. Then evaluate low-HP healing, the low-HP attack buff, and ally rescue on surviving units. An already defeated unit never receives a turn.
- Generate one seeded initiative tie-breaker per living actor per round. Sort by effective speed, then the tie-breaker. Front is mandatory while alive for single-target attacks, except A9 prioritizes the back. Area skills hit all living enemies. Strategies decide whether to hold certain active skills or which legal target to prefer.
- Hit is attack accuracy minus target evasion, clamped to 70–100%. Accuracy loss subtracts ten percentage points. Roll critical only after a hit. Critical chance is capped at 35%, evasion at 25%. Roll damage once per successful hit. Round to the nearest integer and clamp to at least one before shields. Heal and shield values round to nearest integer. HP is clamped to the unit's initial maximum.
- Start with 30 energy. Successful or missed normal attacks add 25 energy after resolution. A direct hit that removes HP gives the defender ten energy once per round. Status ticks and absorbed hits grant no energy. Spend 100 before resolving an active. No manual actions can bypass the cap of 100.
- Two-round buffs apply immediately and expire after the following round. Distinct A7 sources stack under the 40% attack cap in engine v2. Engine v1 remains available for earlier seeded replays. Damage-over-time effects tick on the next two round starts. Reapplying a status refreshes it. Stun and freeze share one slot and cannot be reapplied until the target takes an action after the skipped turn. The catalog has stun but no freeze source.
- Ranked and tournaments use half-level scaling. Ranked CPR pairing sorts by effective individual CPR, breaking equal values by species ID. UNQ uses CL for protection, and Legacy uses the original rank. The limits are one rank for the strongest rank, two ranks per pair, and 15%, 25%, and 10% for strongest, paired individual, and team CPR respectively.
- Bosses are a separate combat input in the same engine, with a fixed snapshot per player and period. The boss uses front-first single hits and a half-ATK sweep in rounds four, eight, and twelve. Poison, actual HP damage and weekly normalization use personal HP. Bosses have 100 base accuracy, zero base critical chance and zero evasion. Screens and poison follow the existing engine rules.

## Migration and rollback

### Prepare and migrate

Stop and drain all bot processes and legacy writers, and prevent them from reconnecting while taking a backup or transferring database authority. The Zoo transaction fence covers Zoo settlements and authorization writes on this runtime. It cannot stop an older binary, an in-flight legacy collector, an operator, or another service with database write access.

Configure explicit `ZOO_ADMIN_URI` and `ZOO_ADMIN_DB` for the restored staging database. Run `node scripts/zoo-cutover.js prepare` to create a paused cutover marker and record its ID. The default migration command with `ZOO_MIGRATION_URI` and `ZOO_MIGRATION_DB` only reads. Review quarantined quantities and durability before applying. Valid decimal strings are normalized. Unrecognized keys and ambiguous encodings stay in quarantine. Applying with `--apply` requires a paused fence, updates each player in a transaction, and rebuilds the Zoo counters and valuation without altering balances or level rewards. An existing V2 player is repaired only from a matching quarantine entry. The old V1 inventory is never copied back over settled V2 ownership.

Take and verify a replica-set backup while writers are drained. Use `node scripts/zoo-cutover.js checkpoint /protected/location/zoo.json` to write a manifest covering every collection, index and BSON record in the paused database. The manifest is a verification artifact and does not contain the data itself. Keep it next to the database backup with restricted access. After verifying the restored copy and getting rollout approval, activate a prepared database with `node scripts/zoo-cutover.js activate /protected/location/zoo.json`. Set `ZOO_V2_ENABLED=1` and `ZOO_CUTOVER_ID` to the recorded ID when starting the compatible runtime. Startup refuses V1 mode once cutover or a Zoo transaction ledger exists, and refuses V2 mode for a missing, paused or retired marker.

Historical discovery timestamps stay null. For an existing player, `totalHunts` and `totalAnimalRolls` represent activity observed after migration, with unknown earlier activity. Trading uses a proven lower bound of 100.

### Upgrade from the remediation build

The final features add collections and indexes for boss players, tournament registrations and Unique event entries. Keep earlier operation receipts, Unique allocations and ownership history. There is no destructive migration or rewriting of existing Zoo players. The new qualifying PvE counter starts from zero where absent. Active collection discoveries remain eligible for an achievement backfill after the final feature gate and the Unique season are active. The current shard task day initializes the new qualification counters once, retaining claims already credited that day and the balance of all earned shards.

### Preserve post-cutover state during rollback

1. Drain or revoke the credentials of every writer, then pause Zoo settlements with `node scripts/zoo-cutover.js pause <cutover-id>`. Pausing fences off new Zoo transactions across processes. Completed operation receipts remain readable for safe retries.
2. Capture a fresh checkpoint and database backup from the authoritative paused database. For application-only rollback, use a cutover-compatible runtime against the same database and activate that latest checkpoint. An older V1 binary cannot understand the state and must be fenced off at the infrastructure level.
3. For a database restore, restore the **latest paused backup** into a different database on the same replica set. Review escrow reconciliation. With `ZOO_ADMIN_DB` set to the restored database, `ZOO_SOURCE_DB` set to the still-retained authoritative database, and both on the same `ZOO_ADMIN_URI`, run `node scripts/zoo-cutover.js verify-restore /protected/location/zoo.json`. It compares the manifest against both databases. The operator must retain the actual authoritative source. An old backup and its own old manifest are insufficient evidence.
4. Run `node scripts/zoo-cutover.js activate-restored /protected/location/zoo.json` only after that verification and approval. It validates open escrow against migrated owners and Unique serial references, then retires the source and enables the restored database in one MongoDB transaction. Retrying the same completed handoff returns the existing marker. Never resume a retired source. Keep its backup and journal available for investigation.

This is a forward-preserving restore and compatible application rollback. It does not replay older backups, reconstruct missing transactions, or activate a handoff across independent replica sets. If the current authoritative source is unavailable, escrow cannot be reconciled, the checkpoint changes, or the replica set cannot perform the atomic handoff, activation stops. Independent writers must remain drained for the checkpoint and restore verification. A replay TTL deletion or another data change in that window invalidates the checkpoint.

## Settlement policies

Coin taxes round up on cumulative gross per listing. A partial fill pays the incremental amount, so splitting a purchase cannot change the total. NPC sales charge zero tax. The bulk crate limit is ten per command. Legacy single-sale prices retain V1 prices. The daily shard tally uses Myanmar midnight. No fabricated season dates are used.

A restricted player cannot enter or extend an economic commitment. Expired listings and trades still release held assets. A valid accepted auction bid remains binding after a restriction, so settlement cannot confiscate either party's held assets. Recovery isolates a damaged offer and retries it with persisted backoff. The owner can inspect overdue recovery counts with `kzoostats`.

## Configuration and release gates

| Setting | Default | Use |
| --- | --- | --- |
| `ZOO_V2_ENABLED` | Off | Enables the staged registry after migration. Existing language choices are retained. New Zoo V2 accounts default to English. |
| `ZOO_V2_TRADING` | Off | Admits new Trade, Market and Auction commitments when Core is active. Independent of Final. Escrow recovery and authorized cancellation remain available. |
| `ZOO_V2_FINAL` | Off | Additional master gate for the final scheduler, match crates and final Unique sources. Requires `ZOO_V2_ENABLED=1` and the active cutover. |
| `ZOO_V2_RANKED`, `ZOO_V2_RANKED_POLICY` | Off | Enable under the final gate. Set JSON with a single `seasonStart` at a configured Myanmar midnight, supplied as a calendar date or an explicit-offset timestamp. The worker expires tickets at 90 seconds and records cosmetic season history when a player next enters. |
| `ZOO_V2_BOSS` | Off | Enables daily attempts and the weekly boss scheduler under the final gate. Weekly HP is frozen at event creation. For the first event, eligible activity is a successful Zoo hunt or a completed non-training, non-tournament battle during the prior 14 days. Rewards settle after the event closes using participant receipts. |
| `ZOO_V2_TOURNAMENT` | Off | Enables weekly scheduling under the final gate. Registrants can revise their reserved lineup before registration closes. Selection searches in registration order, largest bracket first, in bounded resumable steps. |
| Unique Season 1 | Unscheduled | After explicit release approval, create its record with `initializeSeason(startsAt, endsAt)`. Four 14-day event windows are derived from its start. No season dates are created implicitly. |

Ranked payout changes are cosmetic season titles and history. Boss attempts use database reservations and immutable snapshots. Daily first-clear coins, Battle EXP and crates share match caps. Eligible players claim daily boss, hunt and qualifying PvE shards through `kunique tasks`. Weekly boss and tournament grants use separate caps and receipts. Daily qualification uses Myanmar calendar days and PvE difficulty is compared to the battle-start level.

Tournament matches process one automatic series game at a time. A drawn game gets one rematch, followed by remaining HP ratio, normalized HP damage and a seeded tie-break. The scheduler records match seeds and outcomes. The final transaction validates that all four prize recipients are distinct. A championship result allows one atomic final image claim. Tournament prizes total at most 40,000 coins and seven crates. The champion's Unique reward uses the tournament pool and honors the per-season limit.

Unique event progress counts eligible hunts and qualifying PvE wins. The settlement seed ranks one entry per eligible account, with unused slots carried within the same season. Achievement allocations are tied to their species and atomic season counters. Actual Zoo V2 hunt and difficulty-qualified PvE counters establish those achievements. Existing collection history is checked in a gated backfill. Use `kunique event` for qualification and the settled draw seed.

Unspecified operating details used in this branch include a three-use durability warning, a ten-crate command limit (including `all`), a 24-hour direct offer timeout, and cumulative ceiling tax rounding. The rarity label marks a global supply of up to five as scarce. These details affect display or bounds and leave the approved probability and reward tables intact. Zoo writes use document transactions and a persistent cutover fence. A compare-and-set guard rejects stale, guarded legacy economy/progression saves on migrated accounts while V2 is enabled. Independent-process tests cover representative wallet, quest and Zoo writes. Full legacy-game multi-process and live Discord rehearsals remain pending.

The imported draft includes local artwork at `assets/zoo/battle/<species-id>.png` and application emoji sources in `assets/zoo/emoji/`. The renderer uses one 720×480 PNG at most and falls back to Unicode or text. The staging application has all 170 verified emoji mappings. Production mappings, visual approval and in-client staging review are pending. Existing Burmese names and localized interface text use the current localization utility. Species and skill names without approved Burmese names use their English catalog spelling.

## Verification and performance

Run the full suite with separate Node test workers and a disposable replica set, as in the existing quiz workflow. Set `QUIZ_TEST_MONGO_URI` for the test `quiz_ci` database and `ZOO_TEST_MONGO_URI` for the `zoo_v2_test` URI. The Zoo test harness creates and removes its own uniquely named database. When using Docker, give the test replica set sufficient file descriptors for concurrent index and archive operations, for example `--ulimit nofile=16384:16384`.

```sh
npm test -- --test-isolation=process
node scripts/zoo-simulate.js
git ls-files -z '*.js' | xargs -0 -n 1 node --check
git diff --check
```

Using shared-process test isolation with both MongoDB test URIs made the two test files contend for the default Mongoose connection. Separate Node test workers are required for the combined integration run. On this branch, replica-set tests exercise concurrent hunts, selling, trade acceptance, escrow and auction settlement, collection and shard claims, serial minting, ranked settlement, migration dry run and repeated apply, and rendering failure after committed battle settlement.

The seeded simulation executed 100,000 battles and 100,000 loot trials. It covered all 170 species, all ten Unique species, all five roles, identical teams, adjacent ranks, varied team roles, and level differences. Identical teams produced 8,266 left wins, 8,255 right wins, 146 draws and 2,907 timeouts. The difference among decisive wins was about 0.07 percentage points. Level 1 won 8 of 16,666 equal-lineup comparisons against Level 50. The remediation run measured 3.834 s in total for combat, with p50 0.0224 ms, p95 0.0623 ms, p99 0.2041 ms, and a 20.1583 ms maximum. Warm Canvas p95 was 56.1457 ms. These measure local simulation and rendering, without Discord network time.

Observed crate means were 998.4804 direct coins, 52.8443 animal NPC inventory value, and 42.1976 profile EXP. The analytical checkpoints are 1000, 53.90, and 42, respectively. Max-gear catches averaged 8.4984 in the run versus an analytical mean of 8.5. Zoo metrics distinguish coin creation and burning from NPC inventory value and record market volume and equipment availability.

## Release status

The branch remains staged. Keep rollout gates closed pending a rehearsal on an approved representative restored data copy, live Discord and legacy-game load tests, final assets, and explicit approval of the actual ranked and Unique season start dates. Production deployment, release publication and merging require separate approval.

### Remediation verification

The suite tests the imported authorization flow, exact interrupted-operation receipts, post-cutover restore and atomic handoff, and `SIGKILL` before and after commit. Independent bot processes simultaneously run a hunt, NPC sale, final trade confirmation, auction bid and shard craft for one account and check exact settled and held assets. If `ZOO_TEST_ROLLBACK_CONTAINER=keo-zoo-remediation-mongo` names the disposable test container, the rollback test additionally runs `mongodump` and `mongorestore` before verifying the restored data through the cutover CLI. The test harness uses an isolated loopback MongoDB replica set. Owner-only `kzoostats` reports today's Myanmar-time ledger, available and escrowed inventory value, equipment stock, and overdue recovery counts.

The security upgrade resolves the OIDC environment/allowed-hosts advisory for the locked MongoDB Node driver and its transitive Mongoose entry. Mongoose is locked at 9.13.4 and the MongoDB driver at 7.9.1. A clean registry audit does not cover deployment configuration or application security.

### Final feature verification

Run the isolated integration suite as above and use `node scripts/zoo-benchmark-final.js` for reproducible boss, tournament and Canvas measurements. That script exercises 25,000 seeded boss attempts, 100 full 32-player tournament computations and 40 PNG renders. The integration suite separately times a persisted eight-player bracket, including prize settlement. These fixture measurements exclude Discord traffic and production MongoDB load.

### Resource-constrained pre-release verification

Run `node scripts/zoo-load.js budget 145` with the disposable loopback `rs0` fixture running. The driver creates its own database, seeds 792 synthetic accounts, and starts the normal bot entry point. Its Discord transport shim feeds real registered commands and auto-answers the quiz, without connecting to Discord. It exercises hunting, PvE, both bosses, marketplace listing and purchase, the 806-question quiz bank, and the automatic tournament worker. The 24-request render burst runs after the sustained window. Use `node scripts/zoo-load.js budget 50 128 8 normal` for one rotating command every two seconds without a scheduled tournament or burst. The report includes first and complete response timings, steady RSS samples, peak RSS, heap and timer counts after drain, and committed work counts.

The harness verifies CPU and memory cgroup settings before describing them as hard limits. If the host does not enforce the requested Docker flags, budget mode uses a Linux process CPU governor, a 512 MiB RSS watchdog and an explicit V8 old-space limit, 256 MiB by default in the harness. The optional fourth and fifth arguments set V8 old-space and semi-space sizes in MiB. The verification soak used `node scripts/zoo-load.js budget 225 128 8`. These flags are test inputs and are not imposed on the normal bot startup. The governor charges cumulative CPU time across bot threads, with Linux tick granularity. It approximates CPU contention and does not reproduce Render scheduling, Discord network latency, or a private Atlas network hop. Baseline comparisons should use the same driver and workload, with MongoDB kept separate from the bot budget.

The Zoo V2 bot uses a 16-connection MongoDB pool with idle socket expiry. The renderer uses one reusable 720×480 surface, one PNG encode at a time, low-compression lossless PNG, a 48-entry sprite cache and a six-item queue. A queued render has up to 1.4 seconds to start. The first native load has up to 6.5 seconds once admitted. Subsequent renders have four seconds to draw and encode the PNG. A full queue, timeout, render failure or rejected Discord attachment sends the settled battle as text. Missing or invalid sprites use Unicode within the PNG. Sampled battle-render logs include stage timings and numeric Discord error codes when available. Tournament selection reads indexed registration pages and checkpoints its traversal so it does not load the whole roster into one transaction.

A local process-budget benchmark targeted 0.15 vCPU and a 512 MiB RSS ceiling. It used the registered battle command, real PNG encoding and a simulated Discord reply. The previous cold battle fell back to text after 2.53 seconds. Three fresh runs with separate deadlines attached all three cold images in 2.40–3.07 seconds and all 120 warm images with per-run p95 of 68–136 ms. The highest sampled RSS was 140.2 MiB. Each 24-request burst attached seven images and returned text for 17 requests at the queue cap. These measurements exclude live Discord network time and Render runtime behavior.

Run `node scripts/zoo-daily-boss-sweep.js` for 30,000 seeded encounters across five battle levels, including common tanks and supports, mixed mid and high ranks, and teams drawn across the catalog. The approval configuration is unchanged. A high completion rate is expected when three animals have up to 12 rounds to exhaust HP sized to six reference rounds. The sweep records losses and timeouts separately.

The three-member `rsZooPerf` rehearsal requires a disposable container named `keo-zoo-failover-mongo` with loopback ports 27117–27119 and all three MongoDB members running. The archive driver `node scripts/zoo-restore-failover.js` restores a varied synthetic V1 fixture, dry-runs and applies migration, performs a forced primary stepdown during a transaction, verifies receipt replay, then verifies and activates a fresh restored database. It only uses the named local fixture. The single-member integration suite also runs the physical rollback and process-kill coverage with the existing isolated test environment variables.

## Pre-release staging handoff

See [Zoo V2 pre-release checklist](zoo-v2-release-prep.md) for CI, the species asset inventory, the isolated Discord test matrix, the hard-limit soak plan and synthetic cutover evidence requirements.

The [core hosted performance harness](zoo-v2-performance.md) runs the isolated startup, idle, normal, sustained, burst, and drain phases with strict decimal memory thresholds.
