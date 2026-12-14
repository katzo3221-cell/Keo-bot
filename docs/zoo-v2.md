# Zoo V2

## Repository audit

Base is GitHub main at `45fbc3b`. The checkout that preceded this work was the separate authorization PR branch. Zoo V2 keeps quiz, betting limits, matchmaking outside Zoo, and authorization from its main-branch base. It does not include the unmerged authorization PR.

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
- Two-round buffs apply immediately and expire after the following round. Damage-over-time effects tick on the next two round starts. Reapplying a status refreshes it. Stun and freeze share one slot and cannot be reapplied until the target takes an action after the skipped turn. The catalog has stun but no freeze source.
- Rank-protection thresholds and battle crate drop rates remain pending approval. Keep rated and boss/tournament reward-bearing paths disabled. Any further balancing relies on measured results and explicit approval.

## Migration and rollback

Quiesce all bot writers and back up the target with a MongoDB replica-set snapshot or a transaction-consistent database dump. Rehearse restoring the snapshot into a separate database and record the snapshot ID. Run `ZOO_MIGRATION_URI=… ZOO_MIGRATION_DB=… node scripts/zoo-migrate.js > audit.jsonl` against an isolated restored copy. The default mode only reads. Treat audit output as player data and keep it outside Git. Review quarantined source keys and amount mismatches before any write migration. The explicit `--apply` mode populates `zooV2` and leaves V1 data and economic fields in place. After applying to the isolated target, rerun dry-run and verify no rows need changes. Verify player quantities, levels, EXP, equipment and team reservations before activating the staged registry.

Keep the global `ZOO_V2_ENABLED` flag off until migration and release approval. Historical discovery timestamps stay null. For an existing player, `totalHunts` and `totalAnimalRolls` represent activity observed after migration, with unknown earlier activity. Trading uses a proven lower bound of 100. A restarted or rolled-back process must not resume V1 writes after V2 writes have occurred. Disable writers, export post-cutover transactions, reconcile progress and escrow, and validate a restored database before restarting. Restoring an old snapshot alone would lose post-cutover writes.

## Settlement policies

Coin taxes round up on cumulative gross per listing. A partial fill pays the incremental amount, so splitting a purchase cannot change the total. NPC sales charge zero tax. The bulk crate limit is ten per command. Legacy single-sale prices retain V1 prices. The daily shard tally uses Myanmar midnight. No fabricated season dates are used.

## Configuration and release gates

| Setting | Default | Use |
| --- | --- | --- |
| `ZOO_V2_ENABLED` | Off | Enables the staged registry after migration. Existing language choices are retained. New Zoo V2 accounts default to English. |
| `ZOO_V2_RANKED`, `ZOO_V2_RANKED_POLICY` | Off | Ranked queue and settlement require an explicit season start and approved rank and individual CPR gap thresholds. Players join, check for a match and cancel through the command. |
| `ZOO_V2_BOSS` | Off | Enables combat only for explicitly approved, scheduled boss records. Contributions persist. Qualification, reward tables and boss shard payouts require finalized rules. |
| `ZOO_V2_TOURNAMENT` | Off | Enables registration and bracket play for scheduled records. Entry snapshots reserve selected animals until the event ends. Payout budgets and award rules are pending. |
| Unique Season 1 | Unscheduled | Create a tested season record via `initializeSeason(startsAt, endsAt)` only after approval. No automatic season creation or restart. Event, achievement and tournament mint routes have no enabled reward source. |

Hunt and shard allocations are independent. Crafting has an atomic one-craft-per-player-per-season limit. Daily hunt and qualifying PvE task claims are idempotent. The daily boss task and weekly 50-shard reward require qualification thresholds. Battle crate payouts and unspecified casual match currency and Battle EXP are also gated. Existing profile level rewards and battle level-up rewards are issued from their existing schedules.

Unspecified operating details used in this branch include a three-use durability warning, a ten-crate command limit (including `all`), a 24-hour direct offer timeout, and cumulative ceiling tax rounding. The rarity label marks a global supply of up to five as scarce. These details affect display or bounds and leave the approved probability and reward tables intact. The alternate V1 game paths still need a multi-process load rehearsal. Zoo writes use document transactions, and a compare-and-set guard rejects stale single-document legacy balance changes on migrated accounts while Zoo V2 is enabled.

Local artwork may be supplied as `assets/zoo/battle/<species-id>.png`. The renderer uses one 720×480 PNG at most and falls back to Unicode or text. There are no supplied final sprites, GIF packs or emoji IDs on this branch. Existing Burmese names and localized interface text use the current localization utility. Species and skill names without approved Burmese names use their English catalog spelling.

## Verification and performance

Run the full suite with separate Node test workers and a disposable replica set, as in the existing quiz workflow. Set `QUIZ_TEST_MONGO_URI` for the test `quiz_ci` database and `ZOO_TEST_MONGO_URI` for the `zoo_v2_test` URI. The Zoo test harness creates and removes its own uniquely named database.

```sh
npm test -- --test-isolation=process
node scripts/zoo-simulate.js
git ls-files -z '*.js' | xargs -0 -n 1 node --check
git diff --check
```

Using shared-process test isolation with both MongoDB test URIs made the two test files contend for the default Mongoose connection. Separate Node test workers are required for the combined integration run. On this branch, replica-set tests exercise concurrent hunts, selling, trade acceptance, escrow and auction settlement, collection and shard claims, serial minting, ranked settlement, migration dry run and repeated apply, and rendering failure after committed battle settlement.

The seeded simulation executed 100,000 battles and 100,000 loot trials. It covered all 170 species, all ten Unique species, all five roles, identical teams, adjacent ranks, varied team roles, and level differences. Identical teams produced 8,266 left wins, 8,255 right wins, 146 draws and 2,907 timeouts. The difference among decisive wins was about 0.07 percentage points. Level 1 won 8 of 16,666 equal-lineup comparisons against Level 50. Combat took about 4.44 s in total, with p50 0.026 ms, p95 0.065 ms, p99 0.222 ms, and a 28.394 ms maximum observed in that run. Warm Canvas p95 was 29.217 ms. These measure local simulation and rendering, without Discord network time.

Observed crate means were 998.4804 direct coins, 52.8443 animal NPC inventory value, and 42.1976 profile EXP. The analytical checkpoints are 1000, 53.90, and 42, respectively. Max-gear catches averaged 8.4984 in the run versus an analytical mean of 8.5. Zoo metrics distinguish coin creation and burning from NPC inventory value and record market volume and equipment availability.

## Release status

The branch is ready for review and isolated staging. Keep all rollout gates closed pending an approved migration rehearsal on a restored data copy, a real Discord smoke test, and final art and reward policies. Production deployment, release publication and merging require separate approval.
