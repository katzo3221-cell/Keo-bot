# Restart-safe drain bridge — QA only

This revision supersedes a95e749 for review. Do not deploy it without new
approval and an independently verified initial handover.

A one-use ticket in legacy_writer_control (document _id: bridge, protocol: 1)
must already exist in authorized phase before startup. The operator must
separately authorize and provision it after all old writers are excluded.
No provisioning tool is included. The runtime receives LEGACY_WRITER_TICKET
through a secret mechanism; it must not be logged. Verify that MONGO_URI
selects the intended database before any future execution.

The guard uses majority read/write concerns and an atomic conditional update
to claim a ticket. The guard refuses any existing zoo_cutover document or
animal_transactions receipt before claim and before Discord login. The
application connects and initializes models only after claim. Any failure or
crash leaves the ticket unusable by a new instance. No TTL or auto takeover.

Owner drain closes local admission and persists closing state. Existing
operations may finish. A drain witness alone does not seal the writer.
On verified shutdown, disconnect the Discord client and application MongoDB
connection before majority-acknowledged seal. An interrupted shutdown or
uncertain close must not be treated as clean. Never manually reset the ticket
without fresh owner authorization, proof of process death, and reconciliation.

This is mutual exclusion for cooperating bridge processes, NOT a database
fence for the currently running uninstrumented legacy bot or V2. The approved
V2 candidate does not check this ticket. Do not create a Zoo cutover marker
while any bridge or legacy process can write. The check and marker creation
are not one atomic cross-version protocol. A malicious or mistakenly
reprovisioned ticket can invalidate the protection. The initial handover
and safe Render restart sequence remain BLOCKED. The earlier offline planner
pins the previous bridge SHA and must be re-reviewed before use.
