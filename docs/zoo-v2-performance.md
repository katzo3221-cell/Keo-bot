# Zoo V2 performance and stability harness

The harness uses the normal bot entry point and MongoDB writes with a synthetic Discord transport. It never logs in to Discord or sends external HTTP requests. It uses core Zoo V2 with the final, ranked, boss, and tournament gates off. Trading and Quiz manual acceptance are **SKIPPED**. The existing automated suites still exercise both systems.

## Local fixture and execution

Use Node 24 and an isolated Linux MongoDB 7 or 8 replica set on loopback port `27029`. The harness checks replica name `rsZooPerfLoad`, the single advertised member `localhost:27029`, a fresh `zoo_perf_<12 lowercase hex digits>` database, and synthetic provenance. It verifies the provenance and active cutover ID again before the application initializes. It generates only synthetic players. Local test data is removed after a completed audit unless `--retain-local` is supplied.

For example, provision a disposable replica in a separate terminal or sandbox:

```sh
docker run -d --name keo-zoo-perf -p 127.0.0.1:27029:27029 mongo:8.0 \
  --port 27029 --replSet rsZooPerfLoad --bind_ip_all --setParameter enableTestCommands=1
docker exec keo-zoo-perf mongosh --quiet 'mongodb://127.0.0.1:27029/admin?directConnection=true' \
  --eval 'rs.initiate({_id:"rsZooPerfLoad",members:[{_id:0,host:"localhost:27029"}]})'
```

Wait for `db.hello().isWritablePrimary`. Use a fresh fixture with no other callers if server failpoints are enabled. The MongoDB process is outside the service's resource limit, matching managed Atlas.

```sh
npm ci
node scripts/zoo-perf.js --mode budget --seed keo-zoo-perf-v1 --faults \
  --out /tmp/keo-zoo-perf-local
```

The default phases are cold startup and first battle, 5 minutes idle, 10 minutes normal at 0.5 commands/s, 30 minutes sustained at 4.5 commands/s, one 24-request burst, and 10 minutes of drain. The schedule is seeded with randomized intervals. The default 192 players rotate through the workload with normal game cooldowns. The final audit replays synthetic receipts against inventory, coins, equipment, hunt/pity/discovery counters, team state, battle records and replays, and all 32 writer fences. Fault mode is local-only and exercises native/attachment errors, a disconnect, transaction retry, a server timeout, same-ID replay and orderly restart. Server failpoints require MongoDB test commands. The existing integration suite complements this with competing-player transactions, process termination before and after commit, escrow recovery, and rollback.

| Option | Behavior |
| --- | --- |
| `--mode local` | Native scheduling, combined process RSS. Useful for short smoke tests. |
| `--mode budget` | Approximates 0.15 vCPU with a process CPU governor. The controller and application RSS are both counted. |
| `--mode kernel` | Requires a dedicated cgroup with exactly 0.15 vCPU and 512 MiB memory. Uses cgroup accounting. |
| `--idle`, `--normal`, `--sustained`, `--drain` | Duration in seconds for an individual phase. A short run cannot earn acceptance. |
| `--rate`, `--normal-rate`, `--players`, `--seed` | Schedule settings. Rate 4–5 commands/s and 7,200–9,000 scheduled sustained requests are required for acceptance. |
| `--weights` | JSON object of percentages totaling 100 with keys `hunt,zoo,gear,account,battle,animal,team`. Defaults are 35,15,10,10,20,5,5. |
| `--app` | Local-only checkout path for baseline comparisons. Install that checkout's locked dependencies. |
| `--profile` | Captures `sustained.cpuprofile` with the in-process V8 profiler in local mode. Set `--sustained` to at most 120 seconds. Use an unprofiled run for the acceptance measurements. |

A short comparison example uses the same flags on the two checkouts:

```sh
node scripts/zoo-perf.js --mode budget --idle 12 --normal 20 --sustained 60 --drain 12 \
  --normal-rate 1 --rate 4.5 --players 192 --seed keo-zoo-perf-v1 --faults --out /tmp/keo-zoo-perf-short
```

Use the same controller checkout for the pair. Set `--app` to the baseline checkout for the first run and save each report in its own output directory. Run the pair sequentially on the same fixture. The seed controls command scheduling and the synthetic command's hunt and battle entropy. Authoritative game cooldowns still use elapsed wall time.

To measure a command category in isolation, use the same seed and rates for both versions and give that category 100% weight. For example, use `--mode local --idle 2 --normal 2 --sustained 12 --drain 2 --normal-rate 1 --weights '{"hunt":100,"zoo":0,"gear":0,"account":0,"battle":0,"animal":0,"team":0}'`. Divide the sustained bot CPU time by accepted commands for CPU per command. This includes the bot's background activity during that phase. A V8 profile samples JavaScript and native bindings on the main thread, while the process CPU measurement also counts native worker threads.

Exit `0` means the configured full test met its automated acceptance checks. Exit `1` means a threshold, integrity check, or required test phase failed or a shortened profile was used. Exit `2` means configuration or report generation failed. The controller stops workload generation at **300,000,000 bytes**, resumes any throttled worker for drain, then bounds shutdown time. A shortened local pass never grants hosted or release acceptance.

## Hosted command after explicit approval

Use a temporary, manually launched **benchmark-only** Render service. Keep Auto-Deploy off and use an approved commit, Node 24, health check `/`, and a **separate** Atlas cluster and database for the performance run. Do not use the existing Zoo staging service or its database. The launch gate requires all of the following:

- `KEO_PERF_HOST` and `KEO_PERF_REPLICA` pin the dedicated performance cluster.
- `KEO_PERF_ATLAS_URI` is supplied through Render's secret environment, using an SRV URI with no options, the dedicated `zoo_perf_*` user, and the named synthetic database. The harness enforces TLS, replica identity, `admin` authentication source, and one `readWrite` role scoped to the synthetic database. The known staging and production hosts and users are rejected.
- `KEO_PERF_CONFIRM` equals the selected `zoo_perf_<12 lowercase hex digits>` name. A reviewed infrastructure operator precreates the sole `zoo_perf_provenance` collection with one document having `_id: "zoo-perf-synthetic-v1"`, `purpose: "synthetic-only"`, `database: "<selected name>"`, and `state: "empty"`. The initializer refuses any other pre-existing collections and claims the marker before writing fixtures. Repeated service launches cannot reuse the database.
- The actual service cgroup must report the exact CPU/RAM settings and kernel peak accounting. A mismatch stops before the first database connection.

Use `npm ci` as the build command and the following start command only after approval:

```sh
node scripts/zoo-perf.js --mode hosted --database "$KEO_PERF_CONFIRM" \
  --seed keo-zoo-perf-v1 --out /tmp/keo-perf-results
```

The command finishes after its audit and emits machine-readable `KEO_PERF_REPORT <byte-offset> <base64>` chunks to Render logs for retrieval from a Shell-free plan. Decode and concatenate the chunks in offset order. The Markdown result is written next to the JSON report. A supervisor restart cannot claim the used marker. Plan for at least 55 minutes plus startup/audit, a dedicated 0.15-vCPU/512-MiB service, and enough Atlas capacity for a few hundred synthetic accounts and up to several thousand receipts and battle records. Existing hosted staging users and all release flags are outside the run.

## Measurement and rollback

Kernel mode uses `memory.current` and `memory.peak` for the entire service. Local modes sample controller and bot RSS approximately every 20 ms and separately report their peaks. The controller reuses Linux process-stat file descriptors and counts descendant processes. Summed RSS can count shared pages more than once. A sampled peak cannot exclude a larger transient peak between samples. CPU totals include controller overhead, and the bot-only CPU estimate is listed separately. Database command timing is measured on the client and can include event-loop scheduling. Simulated attachment delivery does not measure Discord latency. Reports include application heap, external buffers, RSS, resource types, pool use, query/transaction timings, event-loop delay, render metrics, and the receipt/state audit. A stable short drain is not proof of the absence of a long-lived leak.

The renderer retains one surface, a bounded sprite cache and one recent PNG. At elevated pressure it trims sprite retention and optional menu row caching and narrows render admission. In emergency pressure it returns text for new rendering work and protects existing settlements. Runtime memory protection is preventive. The harness enforces the absolute limit independently. The database schema, indexes, settlement transaction boundaries, reward tables, drop probabilities and season settings are preserved.

If the changes need to be removed, revert the performance change on `feature/zoo-v2` and rerun CI. Keep the test fixture detached from any player database. No data migration or cutover rollback is required. Changing a running service still requires separate deployment authorization.

## Measured candidate runtime options (integration branch)

The Linux candidate launcher is `bash scripts/start-zoo-v2.sh`. It uses exec (no persistent npm or shell wrapper) and `MALLOC_ARENA_MAX=2 node --max-old-space-size=128 --max-semi-space-size=2 index.js`. The performance harness applies the same flags and environment to the bot process; fixture and controller accounting remain unchanged. The original package start command and all release gates remain unchanged. Adopting this launcher on any hosted service requires separate approval; a run using the original startup command does not verify these options. Diagnostic variants are local-only, short, and always NOT ACCEPTED. The individual arena/young-generation experiments improved normal RAM but did not meet idle RAM. The four-connection pool and smaller controller heap did not establish a useful improvement. Do not change pool limits or artwork based on those experiments. Kernel peak evidence and the full 300/600/1800/600-second workload remain required before release.

## Exact kernel evidence (QA-MEASURE-001)

Acceptance fails closed unless a dedicated cgroup v2 initially contains only the controller, has no nested cgroups, enforces the exact CPU/memory settings, includes the forked workload processes, and supplies consistent positive, nondecreasing memory.peak evidence through shutdown and audit. Local and budget runs remain combined-RSS diagnostics; neither can qualify for release even if sampled values pass. The kernel peak is the absolute cgroup peak, not a per-phase sampled maximum; phase peaks are still sampled. Missing or reset kernel counters abort. Run with a fresh dedicated scope, not a shared host cgroup. A dirty worktree cannot qualify. No resource threshold is relaxed.

Mapping reports (grouped smaps, V8 spaces and startup checkpoints) are diagnostics only; PSS is never used for acceptance. Cache-release, compact proc-stat and controller JITless probes are isolated local experiments, not new production defaults. The standard launcher and controller accounting remain unchanged. The renderer can release cached references only when no draw, encode or queue entry is active; the default cache lifecycle is unchanged pending evidence.

The Python standard-library lean-controller prototype (`scripts/zoo-perf-lean-probe.py`) runs only short, disposable loopback diagnostics. It uses the same bot runtime, synthetic Node transport and seed/audit fixture, counts its own RSS plus the Node child process tree, and hashes the original command sequence for comparison with the Node controller. Its output is unconditionally NOT ACCEPTED; it is not a replacement for the reviewed kernel acceptance harness. A production service does not use the probe. Any later adoption as a release measurement controller requires independent parity and kernel-evidence review.

The first mapping/probe run completed all ten workload variants but artifact upload failed because GitHub artifact paths cannot contain a colon. The workflow now uses safe directory names and can rerun only the mapping profile to preserve its detailed report without repeating the completed A/B workloads. The measured compact-stat parser and cache release remain diagnostic; do not adopt either solely from a small run-to-run RSS difference.

### Qualification evidence contract

Full release acceptance requires complete measured phase records (including shutdown and audit), unrounded measured durations, exact workload counts, explicit successful shutdown, zero active players/collectors at drain, reconciled receipt counts and ledger digest, and matching initial/final harness and application revisions. The approved full profile uses 192 players, normal rate 0.5, and the original workload weights. Explicit no-response cooldown rejections are counted separately; no accepted command may lack a response. Scope membership, limits, CPU and peak continuity are sampled throughout the run; a foreign/live escaped process, nested scope, reset, or missing proof fails closed. Sampling does not prove absence of transient changes between samples. The Python controller remains non-accepting pending qualification.

The separately pinned Python qualification mode uses the same fixture and workload, a private read-only cgroup v2 namespace with no effective capabilities and no-new-privileges, exact 0.15 CPU/512 MiB configuration, and membership/limit/peak/CPU checks at each sample. Short kernel qualification remains NOT ACCEPTED by design. The two 125-second drain probes test collector expiration and recovery; they do not substitute for the required 600-second drain or full-duration acceptance. No production settings are changed.

The shared validator also requires protected private cgroups, rejects monitor gaps over two seconds, and retains original receipt accounting with an additional deterministic ledger digest and PNG hash digest. Fault probes include a synthetic unknown commit response followed by same-ID replay. Python scope fixtures test foreign members, nested groups, limit and counter changes, missing protection and monitor gaps. These are synthetic qualification checks, not evidence of a production incident.

### Native qualification environment and structured evidence

The original Bookworm image digest is replayed in a separate disposable native preflight, then the same corrected image is used for both measured runs. Fontconfig, FreeType, DejaVu and Noto Color Emoji are explicit qualification image dependencies. Native failure exceptions and linker output are captured. Cold battle stays measured. A qualification result lists actual phase/resource/render/fault/scope/ledger failures and never grants release acceptance. CPU counters and child registration/reaping records are required, including exact seed/bot/restart/audit roles and clean exits. Short qualification compares the original workload prefix with the verified local schedule and ledger; PNG digests must match between protected runs, with any difference from host-font local PNG digest documented rather than silently claiming byte parity.

Native reproduction (Run 50107856977) confirmed glibc 2.36 and the same Canvas binary can encode PNG after font installation. Original image lacked NotoColorEmoji.ttf and the scrubbed numeric-UID environment raised ERR_SYSTEM_ERROR: uv_os_homedir returned ENOENT. The protected qualification worker now explicitly receives HOME=/tmp; the corrected preflight uses the identical setting. Original-image reproduction intentionally retains its original missing HOME. No production launcher or renderer changes are involved. The preliminary run was cancelled by the subsequent candidate push, so its successful preflight is not a complete qualification.

### QA-RENDER-001: separate rendering comparison

The render-parity job captures actual 720x480 PNGs and renderer input for fixed six-sprite, long-name/draw and boss glyph fixtures plus three synthetic battle commands and their same-operation-ID replay after clean restart. It records Node/Canvas binary versions and hashes, actual font registry, required font hashes, font package versions and fontconfig matches. The common decoder compares full pixels and sprite/name/HP/title regions and creates visual diff PNGs. Fontconfig matches are environment evidence, not proof of Skia's per-glyph selection. Differences require independent visual review; the job does not authorize acceptance. Capture and metadata are diagnostic-only and never run in the measured controller. The original qualification controller and cold battle remain unchanged. Full-duration mode preparation is gated on independent rendering parity approval.

### Full-duration lightweight controller preparation (not authorization)

Full mode is explicitly separate: `--full-acceptance` requires a fresh output directory outside the checkout, exact `--expected-commit`, all four full durations, 192 players, normal rate 0.5, sustained rate 4–5, original seed and `--faults`, plus an external `--approval-file`. The manifest must have schema 1, authorized true, purpose `zoo-v2-full-duration-local`, matching commit and harnessCommit, exact phases/players/normalRate/rate/seed/faults, and a nonempty independent approvalRef. No approved manifest is provided or generated; this is an operator approval interlock, not a cryptographic identity check. Supply it only after independent QA and owner authorization. No push or dispatch job runs the full benchmark.

The controller remains NOT ACCEPTED even after a successful measurement; outside the measured cgroup, run `node scripts/zoo-perf-validate-full.cjs REPORT APPROVAL EXACT_SHA ACTUAL_CONTROLLER_EXIT_CODE` in the clean pinned checkout. The external evaluator uses the original shared strict validator and additionally checks the approval hash, exact seeded schedule, per-kind workloads, individual PNG digests, normal/fault rendering counts, explicit same-ID cold battle replay input and outcome hashes against the audited receipt, uncertain commit identity and observed failure, final natural post-fault drain, and complete ledger counts. It never treats a short diagnostic as accepted. Controller exit 0 means only that a full measurement finished, not release acceptance. The original 600-second drain remains before fault injection; an additional measured 125-second post-fault drain verifies natural expiration before shutdown. The full mode records compact input/receipt proof only for two operation IDs, without PNG capture. The normal measured cold battle is preserved. Exact peak is read through report serialization, with a bounded recheck; the external evaluator is not part of the measured workload. No full-duration run has been authorized or executed in this preparation stage.

Full validation additionally checks the strict sustained CPU limit directly from exact kernel phase-counter deltas (not only the reconciled floating-point report), the realized sustained commands/elapsed-second rate of 4–5, and the measured post-fault drain duration. A scheduled boundary rate of 4.0 may not meet the realized rate after scheduling overhead; no tolerance relaxes the throughput or CPU limit. The default 4.5 is unchanged. The schedule parity regression generates the full sequence at 4, 4.5 and 5 in memory without executing a single benchmark command or opening a database.

CI Run 50119333617 exposed shared test-runner RSS of 283,389,952 bytes triggering the real emergency guard during two unrelated render-behavior unit tests. Normal-pressure renderer unit tests now explicitly control their test-local pressure state. Dedicated pressure/boundary tests and all actual benchmark memory accounting are unchanged. This is a test-environment isolation fix, not a relaxation of runtime thresholds.

### QA-FULL-001–005 remediation

Full validation requires contiguous ordered monotonic phase intervals, bounded post-fault drain start/end and CPU counters, independently reconstructed unique command identities/outcomes joined to the audited durable receipt identity set, cold command latency evidence and an exact single external-validation-required marker. In this source revision accepted permanent commands (including unchanged team writes) create receipts; read-only commands and rejected cooldowns do not. Same-ID replay never adds a second receipt.

The external observer `scripts/zoo-perf-observe-exit.py` creates a fresh retained parent cgroup using the Docker host driver, starts only the protected measured container beneath it, and checks identity, membership and peak/CPU continuity. The observer is outside the measured scope. The parent remains alive through actual container exit and removal; final kernel memory.peak is hierarchical and includes all measured work, report serialization, stdout and exit. It must be strictly below 300000000 and at least the inner recorded peak. Final empty membership, no descendants, actual Docker wait/inspect exit status, child inode, boot ID, nonce and exact report hash bind the evidence. The host observer and artifact custody must be trusted; this is not cryptographic attestation against a privileged host attacker. The external evaluator now takes `REPORT APPROVAL EXACT_SHA OBSERVER_JSON` instead of a caller-supplied exit code. No full approval is shipped. Short protected proof is a separate non-acceptance mode and exercises the new receipt, drain and serialization path without a full-profile bypass.

The first protected exit-proof attempt (Run 50155630115) completed the actual controller workload, all faults and ledger audit, but the outer cleanup check timed out: it required zero dying cgroup objects as well as zero live members. The failed artifact did not preserve the individual cleanup counters, so the precise failing counter was not established. The corrected observer records each counter, verifies the actual host controller PID in the exact Docker child path, and explicitly distinguishes live membership from the Linux `nr_dying_descendants` counter. A single removed, previously observed child may retain kernel references after exit; this is allowed only with no live directories, no descendant groups, no parent members, populated=0, verified controller exit and absent original child path. Multiple dying objects or any live child/member remain fatal. The retained parent continues to include charges from the retired child in its exact memory.peak. No threshold or in-run child scope protection is relaxed.
