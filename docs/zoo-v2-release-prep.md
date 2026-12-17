# Zoo V2 pre-release checklist

Use the feature branch and generated synthetic fixtures for all work below. Keep production Zoo flags off and both production season starts unconfigured. GitHub CI, a staging Discord pass, or a database rehearsal does not authorize changing the live service.

The completed evidence at `7ffe777` includes 81 passing regressions, a 226-second mixed soak, and a physical restore of 960 synthetic accounts with a primary stepdown during a write. Rerun a benchmark or database suite only for a relevant change or a reproduced regression. The existing [operations runbook](zoo-v2.md) explains the transaction fence and atomic handoff.

## CI and main compatibility

- `.github/workflows/zoo-check.yml` verifies the latest `main`, checks syntax, and runs focused Zoo, authorization, Quiz and release-prep tests. The compatibility check uses a Git merge preview without merging. Its tree must match the feature commit and the Quiz files must match `main`.
- A push changing a database-sensitive path runs the full suite against an isolated MongoDB 7 replica set, including physical archive rollback. The `zoo-db-regression` label opts a PR into that suite. Manual dispatch with `database_regression=true` is also available once the workflow is on the default branch. There are no production secrets, deployments or benchmarks in CI.
- Review the latest main ref and required checks again on the final candidate. The approved Quiz bank contains 806 questions, including exactly 50 Math questions.

## Asset checklist

The catalog needs **170 battle PNGs**, **140 static emoji PNGs**, **30 animated emoji GIFs**, and **170 Discord mappings**. Export static battle companions for the 30 animated species. The same artwork can satisfy both static outputs if it meets both sets of constraints. Generic boss art is optional and separate.

1. Obtain approved art and usage rights keyed by all 170 catalogue IDs. Review transparent background, full body, 3/4 view, consistent pixel style, silhouette and animation.
2. Export 128×128-or-smaller files. Battle files go in `assets/zoo/battle/<id>.png` with the existing 1 MiB cap. Discord files go in `assets/zoo/emoji/<id>.png` or `<id>.gif` with a 256 KiB validation budget. Confirm actual Discord upload limits and inspect transparent edges, animation loop and mobile legibility.
3. The checked-in `staging/zoo-v2/discord-emoji.staging.json` contains 170 verified mappings owned by the dedicated staging application. For future updates, generate a separate manifest through the staging uploader and verify it against the application inventory before committing it.
4. Run `node scripts/staging/zoo-assets.js assets/zoo staging/zoo-v2/discord-emoji.staging.json` for the per-species inventory, and add `--require-complete` before accepting a pack. The validator checks structure, size, dimensions, animation and mapping syntax. Verify visual quality and rights separately.
5. Set `ZOO_DISCORD_EMOJI_MANIFEST` for the isolated bot and restart that bot during its approved test window after changing the file. When Zoo is enabled, the runtime verifies the configured entries against the owning application's emoji list. Empty entries, a mismatched application, deleted or unavailable emoji, and lookup failures use Unicode. Verification expires after five minutes and refresh is coalesced. Canvas still uses local PNGs and Unicode, and image failures keep the text result. Verify mobile and desktop displays at the live test window.

### Test application emoji uploader

Inspect the local upload plan with `node scripts/staging/zoo-upload-emojis.js --dry-run`. The dry run reports each species, image format, SHA‑256 and planned emoji name without credentials or network calls.

During an approved test window, use a private staging environment file that supplies `ZOO_STAGE_BOT_TOKEN` and the pinned `ZOO_STAGE_BOT_ID` from `staging.env.example`. Run from one host with one uploader invocation per application. Write the generated manifest outside the checkout.

```sh
node --env-file=/protected/location/zoo-stage.env scripts/staging/zoo-upload-emojis.js \
  --apply --manifest /protected/location/zoo-emoji.generated.json
```

When the staging token is supplied by a managed HTTPS proxy, pass `--use-env-proxy` to Node and use the configured environment bindings.

The uploader checks both the bot user and the owning application. It derives names from the species ID and artwork digest and reuses matching entries from the application. It retries Discord 429 responses using the server's retry interval and saves the manifest atomically after reconciliation and each successful creation. Rerun the command to resume after an interruption or an uncertain POST. The application inventory supplies IDs on every run and species without a verified mapping remain null. Use manual review if the application reports duplicate names or mismatched animation metadata. Point the isolated bot's `ZOO_DISCORD_EMOJI_MANIFEST` at the generated file for the rendering check.

## Isolated Discord staging

`staging/zoo-v2/compose.yaml` provisions a disposable MongoDB 7 member named `rsZooStage` on loopback port 27217. Stopping the container clears the RAM-backed database. The staging launcher restricts the database namespace and replica-set identity. `prepare` creates a provenance record and a **paused** cutover marker.

```sh
docker compose -f staging/zoo-v2/compose.yaml up -d mongo
docker compose -f staging/zoo-v2/compose.yaml exec -T mongo mongosh --quiet \
  'mongodb://127.0.0.1:27217/admin?directConnection=true' \
  --eval 'rs.initiate({_id:"rsZooStage",members:[{_id:0,host:"localhost:27217"}]})'
node scripts/staging/zoo-stage.js prepare
```

Initialize the replica set once per fresh container and wait for its primary. Populate a private copy of `staging.env.example` outside the repository via the staging secret store. The example already pins the supplied test and production bot IDs, private guild, owner and second tester. Supply the dedicated test token only. The production token is unnecessary. Enable the Message Content intent for the test bot and limit channel permissions to the test channels. Allow Send Messages, Read Message History, Embed Links and Attach Files. A staging token must belong to the stated bot and that bot must be installed only in the stated private guild.

When the test team and credentials are ready, run `node scripts/staging/zoo-stage.js activate-core` for the dedicated local fixture. Start the test bot with `node --env-file=/protected/location/zoo-stage.env scripts/staging/zoo-stage.js start-core`. The preflight verifies the bot identity and guild with Discord before launch. The child ignores workstation `.env` and rejects message and interaction events outside the private guild. The launcher enables only core Zoo in the disposable fixture. Use an independently approved stage-only environment for final-mode tests.

### Live Discord acceptance

Two distinct consenting human Discord IDs are needed for the authorization and trading cases. Use test accounts with ordinary roles as well as a staging owner account. Exercise mobile and desktop. Save sanitized timestamps, replies, operation IDs and staging ledger checks.

| Scenario | Expected evidence |
| --- | --- |
| Shared panel and legacy button | One owner posts a panel. A chooses English and B chooses Myanmar from that same panel. A legacy owner-tagged button starts the clicker's private flow. Both accept with their own accounts. |
| Restrictions and retries | Duplicate accept grants the 50,000-coin starter reward once. Existing accounts retain balances. Cross-user private controls, banned accounts and owner-only commands reject appropriately. Record defer/edit or timeout failures. |
| Core Zoo and trade | Hunt, AMV, gear and travel, collection and locks, market partial fill and cancellation, direct trade and auction. Verify inventory, tax, escrow and one receipt per successful operation. |
| Quiz and legacy paths | Play bilingual Math and non-Math rounds, wallet and daily rewards. Verify quiz answer handling, exhausted Math behavior and reward idempotency. |
| Final stage only | With a synthetic schedule, cover ranked matching/timeout, bosses, tournament progression and rewards, crate caps, shards and Unique eligibility. Check one championship PNG. Test missing sprite/unavailable emoji and saturated-render fallback. |

## Hosted synthetic initialization on Render Free

Use the separate `keo-zoo-v2-staging` Node Web Service only after staging service approval. The [inert Blueprint example](../staging/zoo-v2/render.staging.example.yaml) is outside the root Blueprint and leaves both hosted gates closed. Use branch `feature/zoo-v2`, the reviewed commit, build command `npm ci`, Auto-Deploy Off, previews Off and health check path `/`. Use Render's assigned `PORT` (default `10000`). The database-only start commands bind an HTTP health listener after success. Encrypted Atlas credentials belong in Render's environment settings. The startup procedure uses the service start command, so it works without Shell, SSH or a pre-deploy command.

| Environment variable | Value for approved initialization |
| --- | --- |
| `NODE_VERSION` | `24.22.3` |
| `ZOO_STAGE_DB` | `zoo_stage_live` |
| `ZOO_STAGE_MONGO_HOST` | `keozoostage.cd24wr2.mongodb.net` |
| `ZOO_PRODUCTION_MONGO_HOST` | `keo.jckuhe6.mongodb.net` (comparison only) |
| `ZOO_STAGE_REPLICA` | `atlas-xgd7yk-shard-0` |
| `ZOO_STAGE_MONGO_URI` | Secret staging SRV URI. Template below. |
| `ZOO_STAGE_HOSTED_APPROVED` | `1` |
| `ZOO_STAGE_HOSTED_INIT` | `1` |
| `ZOO_STAGE_CUTOVER_ID`, `ZOO_STAGE_HOSTED_ACTIVATE_GENERATION`, `ZOO_STAGE_BOT_TOKEN` | Unset during initialization |
| `ZOO_V2_ENABLED`, `ZOO_V2_TRADING`, `ZOO_V2_FINAL`, `ZOO_V2_RANKED`, `ZOO_V2_BOSS`, `ZOO_V2_TOURNAMENT` | `0` |

Use the `zoo_stage_user` database user on the `KeoZooStage` cluster. It must authenticate against `admin` and have exactly `readWrite` on `zoo_stage_live`. Atlas network access must allow the staging service's outbound addresses. Replace the password placeholder with the URL-encoded staging password only in Render's secret setting.

```text
mongodb+srv://zoo_stage_user:<URL_ENCODED_STAGING_PASSWORD>@keozoostage.cd24wr2.mongodb.net/zoo_stage_live?retryWrites=true&w=majority&authSource=admin&tls=true&replicaSet=atlas-xgd7yk-shard-0
```

1. **Prepare the empty database.** Set the start command to `node scripts/staging/zoo-stage.js prepare-hosted` and manually deploy the reviewed commit. Use a database with no collections and keep other database writers stopped during initialization. The launcher checks the pinned TLS SRV endpoint, authenticated user and sole database-scoped role, and replica primary before accessing collections. It creates synthetic provenance, the paused cutover marker and all 32 paused writer fences in one transaction. Verify the logs show `phase:"paused"` and `generation:1` on first initialization. Record the logged cutover `id` and generation. A restart reads the recognized state without resetting the marker or fences. An unrecognized database with collections or an inconsistent fence set fails closed. Remove `ZOO_STAGE_HOSTED_INIT` from the next configuration.
2. **Activate the staged database only after separate approval.** Set `ZOO_STAGE_CUTOVER_ID` to the recorded ID and `ZOO_STAGE_HOSTED_ACTIVATE_GENERATION` to the explicitly approved paused generation. Change the start command to `node scripts/staging/zoo-stage.js activate-hosted-core` and deploy manually. The existing cutover checks validate the checkpoint and escrow before activation. Confirm the log reports `phase:"active"` and generation incremented by one. This command starts only its health listener. Repeating it for the same completed generation leaves it unchanged. A later intentional pause increments the generation and invalidates the earlier approval.
3. **Start the dedicated bot only after its own approval.** Remove `ZOO_STAGE_HOSTED_ACTIVATE_GENERATION`, retain the recorded `ZOO_STAGE_CUTOVER_ID`, and change the start command to `node scripts/staging/zoo-stage.js start-hosted-core`. Use the following staging values and the dedicated test bot's Gateway-capable token in Render's secret environment. The launcher requires an already-active marker and validates bot identity and private guild membership before spawning. It sets only core Zoo V2 in the child. Final, ranked, boss and tournament flags stay off. Leave season dates unset.

| Environment variable | Value for the separately approved bot start |
| --- | --- |
| `ZOO_STAGE_BOT_ID` | `1582344206175830028` |
| `ZOO_PRODUCTION_BOT_ID` | `1571891286548414574` (comparison only) |
| `ZOO_STAGE_GUILD_ID` | `1582379724221714453` |
| `ZOO_STAGE_OWNER_ID` | `1168888997758640244` |
| `ZOO_STAGE_SECOND_TESTER_ID` | `1111607867192131694` |
| `ZOO_DISCORD_EMOJI_MANIFEST` | `staging/zoo-v2/discord-emoji.staging.json` |
| `ZOO_STAGE_BOT_TOKEN` | Dedicated test bot token in Render's secret environment |

### Diagnosing hosted initialization

The failure log reports `step`, numeric `code`, and a recognized MongoDB `codeName`. Missing or unrecognized identifiers appear as `null`. The log omits the URI, passwords, raw driver and server messages, stacks, and command payloads. A failed initialization transaction can leave the database with zero collections.

| Logged step | What it checks |
| --- | --- |
| `connect-and-authenticate` | SRV/TLS connection and SCRAM authentication against `admin`. Code `18` is `AuthenticationFailed`. |
| `replica-hello` | The selected server must be the expected writable staging primary. |
| `connection-status` | The driver reads `connectionStatus` and verifies the pinned user and the single database-scoped `readWrite` role. Code `13` is `Unauthorized`. |
| `read-synthetic-provenance`, `read-cutover-marker`, `read-writer-fences`, `list-staging-collections` | State and emptiness checks before any initialization write. |
| `insert-cutover-and-fences`, `insert-synthetic-provenance`, `initialize-staging-transaction` | The writes that implicitly create both collections in one transaction, or the surrounding transaction lifecycle, including commit. |

Atlas documents `connectionStatus` on all tiers, SCRAM authentication against `admin`, and implicit collection creation in non-cross-shard transactions. Atlas Free runs MongoDB 8.0 on a replica set. Keep the role check and the atomic transaction in place when investigating a rejected command. [Atlas Free limits](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/) · [Atlas authentication](https://www.mongodb.com/docs/atlas/security-add-mongodb-users/) · [connectionStatus](https://www.mongodb.com/docs/manual/reference/command/connectionStatus/) · [Transactions and operations](https://www.mongodb.com/docs/manual/core/transactions-operations/)

## Longer soak under actual Render limits

1. Pin the commit, Node version, asset checksum and emoji manifest. Confirm the new staging instance's actual CPU and RAM allocation. The previous production measurement used 0.15 vCPU and 512 MiB. Render's current Free plan reference lists 0.1 CPU and 512 MB, so capture the stage service's actual limits before interpreting results. A hard-limited loopback run uses `node scripts/zoo-load.js strict 1800 128 8` with `ZOO_LOAD_CPU_VCPU` set to the confirmed CPU quota and `ZOO_DISCORD_EMOJI_MANIFEST` set to the approved manifest. It refuses approximate quotas, memory other than 512 MiB, or missing assets. The hosted test measures actual Render separately.
2. Run 10 minutes of normal traffic, 30 minutes at about 4–5 mixed commands per second, a 24-command burst, then 10 minutes of drain. Cover hunts, both bosses, PvE, marketplace and Quiz while the tournament worker is active. Measure cold and warm rendering. Inject load with the isolated harness and capture real Discord timing with human testers. Do not automate user accounts.
3. Capture RSS and heap, OOM/restarts, CPU as a fraction of allocation, first and complete response p50/p95/p99 by command, Discord RTT, MongoDB RTT and pool wait, transaction retries, scheduler age, render queue depth, encode concurrency and fallback causes. Record the loaded artwork digest and figures after drain.
4. Accept normal RSS <200 MiB, sustained RSS <300 MiB, peak <400 MiB, sustained CPU <40%, response p95 <2 s and single Canvas encode concurrency. Review committed operation/reward counts, remaining escrow, resource trends and timer/handle cleanup before sign-off.

## Representative synthetic cutover rehearsal

Use the existing `scripts/zoo-restore-failover.js` recipe as a base. It requires the isolated three-member loopback fixture `rsZooPerf` and generated users. Review its existing 960-account results first. Expand the candidate fixture with explicitly generated cases for the release rehearsal. A masked player export still contains production data and is outside this plan.

| Coverage | Synthetic inputs and validation |
| --- | --- |
| Account and economy distribution | Include new, established and restricted accounts, both languages, skewed balances, partial defaults and safe-integer edge cases. Compare all wallet, crate, EXP and reward baselines. |
| Inventory and historical migration | Mix V1 keys and known aliases, numeric strings, unknown keys, rare and Legacy stock, partial durability, historical discoveries and reserved team quantities. Assert by-species quantities, quarantine, and discoverability before and after. |
| Post-cutover state | Create real staged hunts, a partially filled market listing, auction deposit and animal hold, accepted trade, claimed rewards, quiz progress, boss contribution and a held Unique serial. Reconcile receipts, ownership and spendable plus held quantities across restore. |
| Failure and recovery | Quiesce all writers, test stale and tampered snapshot rejection, force a primary stepdown during a transaction and replay the operation ID. Restore the latest paused archive to a distinct database on the same staging replica set, then verify and hand off once. |

Retain the fixture seed, provenance and size; dry-run and quarantine tallies; no-op reapply proof; checkpoint and archive digests; collection/index match; balance, serial and escrow witnesses; election/recovery and migration timing; and operator sign-off. Review missing mappings before enabling any staged writer. Use protected staging storage and exclude production dumps, credentials and player IDs from the evidence.

## Outstanding inputs

- Final artwork, usage rights, test-app emoji IDs, and live visual acceptance.
- Dedicated test Discord token in the secret store, test channel selection, permissions, and availability of the two specified testers. Bot, guild and participant IDs are pinned.
- Approval for separate Render staging, its isolated host and replica, a staging-only credential and synthetic active fixture, and live latency and long-soak memory with the final sprites.
- Rehearsal operator and timing, acceptance of the generated cohort distribution, and protected staging backup retention. Explicit approval for production Ranked and Unique dates, rollout gates, deployment and merge remains required.

## Migration compatibility and independent commerce approval

The following is a future Core-only configuration example. Application to a real environment requires a separately approved cutover.

```dotenv
ZOO_V2_ENABLED=1
ZOO_V2_TRADING=0
ZOO_V2_FINAL=0
ZOO_V2_RANKED=0
ZOO_V2_BOSS=0
ZOO_V2_TOURNAMENT=0
```

### Historical migration evidence

The migration resolves exactly two additional keys, `worm` and `တီကောင်လေး (Common)`, to canonical `worm`. Both were defined in `00a79b86d1060fe9f227a68079e7fd28cd6b4893:data/animals.js`, alongside the V1 price of 5. Commit `1062b12caa139c8b9fe2ef2540756e1b04d25e8a` replaced Worm in V1. The current V2 species file contains Worm in the Common section. The aliases affect migration only.

The exact legacy battle gear definitions are from `1c26a7800cd4285dc7d8f5574fd9803c1511ee2e:data/shopItems.js`. Commit `3e2b497f67e1db6a84252fba9c89ccb2428cc08c` independently shows 15 and 20 uses for the earlier `sword` and `shield` definitions. Commit `468d9ffee81474865ff5fb97e4659305154d16b7` removed combat items, effects and durability consumption. The subsequent hunting catalog and supported aliases supply no approved conversion for these seven IDs.

| Original ID | Name in seven-rank definitions | Rank | Historical maximum uses |
| --- | --- | ---: | ---: |
| `sword1` | Rusty Sword | 1 | 15 |
| `shield` | Old Shield | 3 | 20 |
| `sword` | Old Sword | 2 | 15 |
| `shield3` | Steel Shield | 3 | 35 |
| `armor5` | Dragon Armor | 5 | 75 |
| `blade4` | Flame Blade | 4 | 50 |
| `sword2` | Iron Sword | 2 | 25 |

### Archive and repair semantics

`zooV2.legacyEquipment[originalId]` stores the historical maximum, `archived` status, and independent records for confirmed storage and equipped ownership. Storage preserves the positive integer quantity and original value from `storedItems`. Equipped ownership preserves the original zero-based positions in `items`. Durability is shared by equipment ID, so two occurrences of one ID and one `itemUses` record stay two occurrences and one durability record.

The archive preserves recorded zero, exact safe integers and digit strings, including cumulative uses above the historical maximum. The seven-rank consumer used the nominal maximum for an absent or undefined equipped-use record. The archive labels that case `missing` with `historical-default` provenance. Stored quantity carries no implied remaining durability. Invalid values remain visible with their original data in quarantine. Orphaned `itemUses` records remain quarantined without creating ownership. A rank match provides no basis for conversion. The archive has no gameplay effect, redemptions or compensation. Any conversion requires explicit gameplay approval.

Inventory aliases add using safe integer arithmetic. Discovery aliases collapse to one canonical record and preserve existing discovery metadata and claimed rewards. Fresh team migration takes the first three valid distinct owned species in original order. Proven duplicate slots are recorded by source position. Unknown, unowned and distinct overflow references stay visible. Legacy duplicate quarantine repair uses the original migration rules and corroborating current membership. It leaves the current team intact.

Existing Zoo V2 repair works from quarantine plus the matching original source only. A Worm inventory row with an unmatched source, duplicate evidence, existing Worm ownership or discovery requires reconciliation before restoring inventory. The operator needs evidence about prior repairs and settled ownership for such cases. Discovery-only evidence can still repair the canonical discovery. Generic numeric-string animal repairs require one quarantine row per exact V1 key and the original matching string value. Distinct corroborated source keys may map to the same canonical animal; a valid pending repair adds only that source quantity to settled ownership, without reimporting the snapshot or replacing discovery metadata. A numeric V1 value is not evidence of a previously rejected numeric string. Generic equipment repair separately verifies stored quantity or one equipped occurrence and its matching recorded uses. Duplicate rows, missing or mismatching source, orphaned uses, repeated equipped IDs without slot evidence, and existing settled stock or equipped gear of the same canonical code remain unresolved. Independent confirmed source records can merge into a code absent from the original V2 equipment state. Retired gear repairs archive corroborated ownership and retain malformed or ambiguous data. Repairs consume resolved quarantine entries in the same paused, fenced transaction as the repaired state and summary. Repeated apply performs zero writes once the repair is complete. Migration reports retain allowed catalog values, per-animal counts, archive ownership and durability statuses, canonical discoveries, and duplicate slots. The streaming CLI uses run-local row numbers and redacts account identifiers and raw unresolved payloads. The persisted source and quarantine retain the original values.

Historical dry-run observations were 202 players, 28 potential quarantine entries affecting 19 players, 15 Worm inventory entries totaling 717, and two duplicate team slots. The synthetic fixture tests conserve 717 Worms across 15 entries. A separate authorized dry run and per-player conservation review are required for production.

### Commerce gate and recovery

Only the exact string `1` for both Core and Trading admits new Trade, Market and Auction commitments. An absent or malformed Trading value disables admission.

| Core | Trading | Final | Commerce admission |
| --- | --- | --- | --- |
| 0 | 0 | 0 | Disabled |
| 0 | 1 | 0 | Disabled |
| 0 | 0 | 1 | Disabled |
| 0 | 1 | 1 | Disabled |
| 1 | 0 | 0 | Disabled |
| 1 | 0 | 1 | Disabled |
| 1 | 1 | 0 | Enabled |
| 1 | 1 | 1 | Enabled |

The commands and transactional services enforce admission. Existing operation receipts remain replayable by the original actor and operation kind. Authorized participants can view personal escrow with `ktrade view <id>`, `kmarket view <id>` or `kauction view <id>`. Authorized cancellations remain available subject to the existing terms, including the restriction on cancelling auctions with a valid bid. The bounded escrow worker still processes expiries, winnings, asset returns, refunds and Unique ownership restoration, with the same cutover fences, retries and backoff.

### Testing Chat and rollback

In a separately approved Testing Chat run, verify both languages and existing authorization, inspect personal offers as participants and outsiders, and check that disabled commands and help reflect the gate. With separate approval for Trading admission in an isolated test environment, verify Trade revisions and confirmations, Market partial fills, and Auction bidding. Disable admission with held synthetic escrows and verify permissible cancellations, expiry settlement, refunds, and Unique returns against the isolated ledger. Record manual results and sanitized totals. Trading manual acceptance and Quiz manual acceptance are **SKIPPED**. Hosted performance is **UNVERIFIED / SKIPPED**.

Review every unresolved production row and confirm the future flag configuration before cutover. Review archive interpretation and rollback compatibility on a detached restored backup before approving irreversible migration. Preserve an up-to-date backup containing settled Zoo V2 inventory, the archive, receipts and open escrow. Do not restore the original V1 inventory over a settled Zoo V2 account. Roll back application code through the reviewed cutover and recovery procedure, and preserve the archive and quarantine in the rollback copy.


### Production card-game hotfix integration

PR #13 and #14 retain bounded Discord interactions, session-owned participant locks, message-deletion cancellation and owner-only recovery. The integrated dispatcher permits only the in-memory owner recovery command to bypass database/game/dispatch admission; all other commands retain the Zoo cutover checks and resource limits. Graceful shutdown cancels playing sessions without interrupting claimed settlements.

BJ/SKM do not reserve wagers before settlement. Cancellation before settlement therefore makes no balance change and requires no refund. The card_game_settlements collection records terminal success, draw or rejection under the original Discord command ID, with request evidence and an atomic majority-committed balance transaction. The V2 transaction checks the active cutover ID and fences all participants. A replay returns the matching receipt even during pause, while a conflicting outcome is rejected. Preserve this collection in checkpoint, backup and rollback; never delete receipts or replay an uncertain outcome as a new command. Before cutover preparation, stop and drain all old V1 writers: no V1 writer buckets exist before prepare. No change to card payout rules is intended.

Pray/Curse semantics are intentionally unchanged by this integration: production V1 has no expiry, whereas the prior Zoo V2 implementation uses a 24-hour window for Core. This difference remains an explicit release-policy review item, not a newly approved gameplay change.

The initial card-board send is also bounded. A late Discord reply cannot attach a playable board after cancellation. Redelivery checks the existing majority-visible receipt before starting another round. Card settlement regression tests cover injected failure between PvP balance updates, a cutover pause racing settlement, fresh-process replay, and compatibility with legacy pre-cutover accounts and shared User data. The CI smoke exposes per-phase memory, CPU, latency, and controller/bot RSS for diagnosis; its shortened profile never grants full performance acceptance.

### Recovery remediation and controlled memory comparison

The normal 15-second command drain is a soft deadline for claimed BJ/SKM settlements: shutdown keeps the driver and participant locks alive until the actual transaction and receipt reconciliation path returns. A supervisor can still forcibly terminate a process; such an exit is not proof of quiescence and requires majority receipt reconciliation before handoff. Legacy V1 writer quiescence remains mandatory. The isolated rollback regression now checks successful, rejected and draw receipts, exact restore proof, deletion detection, and replay without balance mutation. The controlled comparison uses the same harness, runner, seed and replica configuration for the two pinned historical commits; the runs are diagnostic only. Per-phase sampled peaks use exact sampled bytes rather than histogram bucket upper bounds, and combined controller + bot RSS accounting remains unchanged. No memory thresholds are relaxed. Sampled RSS does not establish a kernel absolute maximum.

A controlled short diagnostic on the same candidate measured idle/normal RSS at 199417856/202563584 bytes for the control, 195436544/198057984 with two allocator arenas, and 191934464/193900544 with a 2 MiB V8 semi-space. These isolated tests motivate the candidate Linux runtime launcher and matching default harness flags. The controller remains included. The pool cap and controller heap experiments were not adopted. No service configuration was changed; the new launcher must be explicitly selected in a later authorized deployment. Full performance acceptance remains blocked until all limits and exact peak evidence pass.
