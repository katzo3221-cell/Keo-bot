'use strict';

// QA-only runner. It uses the pinned candidate's pure migration projection,
// never the write-capable CLI, and one authenticated snapshot for all reads.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { isDeepStrictEqual: equal } = require('node:util');

const SHA = 'd99e850c62f19370808002e56fcad10ddd8cfc69';
const DB = 'test';
const USER = 'keo_zoo_preflight_ro';
const SET = 'atlas-11o4ze-shard-0';
const HOSTS = ['00', '01', '02'].map(n => 'ac-cnpnedi-shard-00-' + n + '.jckuhe6.mongodb.net:27017').sort();
const GEAR = ['sword1', 'shield', 'sword', 'shield3', 'armor5', 'blade4', 'sword2'];
const AREAS = ['zoo', 'discovery', 'items', 'storedItems', 'itemUses', 'battleTeam'];
const READ = new Set(['changeStream','collStats','dbHash','dbStats','find','killCursors','listCollections','listIndexes','planCacheRead','listSearchIndexes']);
const own = (obj, key) => Object.hasOwn(obj ?? {}, key);
const entries = obj => Object.entries(obj ?? {});
const qty = v => {
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};
const requireCheck = (ok, code) => { if (!ok) throw new Error(code); };
let stage = 'checkout';
let client, session;
const out = process.env.PREFLIGHT_REPORT;
const report = { schema: 1, candidate: SHA, target: 'Keo/test', mode: 'read-only-snapshot-projection', status: 'BLOCKED', checks: {}, rows: [] };

async function main() {
  const root = path.resolve(process.argv[2]);
  requireCheck(execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding:'utf8' }).trim() === SHA, 'candidate-sha');
  requireCheck(!execFileSync('git', ['-C', root, 'status', '--porcelain'], { encoding:'utf8' }).trim(), 'dirty-candidate');
  const { mongo: { MongoClient, BSON } } = require(path.join(root, 'node_modules/mongoose'));
  const { migrateUser, auditUser, migrationAnimal, summarizeState } = require(path.join(root, 'utils/zoo/migration'));
  const { byId } = require(path.join(root, 'data/zoo/catalog'));
  const { findItemById } = require(path.join(root, 'data/shopItems'));
  const { verifyEscrowReferences } = require(path.join(root, 'utils/zoo/cutover'));
  report.checks.checkout = true;
  stage = 'uri-policy';
  const uri = process.env.ZOO_MIGRATION_URI;
  requireCheck(process.env.ZOO_MIGRATION_DB === DB && typeof uri === 'string' && uri.startsWith('mongodb://'), 'explicit-standard-uri-required');
  client = new MongoClient(uri, { tls: true, tlsAllowInvalidCertificates: false,
    tlsAllowInvalidHostnames: false, serverSelectionTimeoutMS: 15000, connectTimeoutMS: 10000,
    maxPoolSize: 2, retryWrites: false, readPreference: 'primary' });
  const o = client.options;
  requireCheck(o.dbName === DB && o.credentials?.username === USER && o.credentials?.source === 'admin' &&
    o.replicaSet === SET && equal(o.hosts.map(String).sort(), HOSTS) && !o.directConnection &&
    o.tls === true && !o.tlsInsecure && !o.tlsAllowInvalidCertificates && !o.tlsAllowInvalidHostnames, 'uri-policy');
  // Reject custom trust/identity material; use normal system TLS trust only.
  requireCheck(!o.tlsCAFile && !o.tlsCertificateKeyFile && !o.ca && !o.cert && !o.key && !o.checkServerIdentity, 'custom-tls-material');
  report.checks.uriPolicy = true;
  stage = 'tls-connect';
  await client.connect();
  const admin = client.db('admin');
  stage = 'cluster-identity';
  const hello = await admin.command({ hello: 1 });
  requireCheck(hello.setName === SET && equal((hello.hosts ?? []).slice().sort(), HOSTS) &&
    HOSTS.includes(hello.primary) && !hello.msg, 'replica-identity');
  report.checks.tlsAndReplicaIdentity = true;
  stage = 'effective-privileges';
  const { authInfo: a } = await admin.command({ connectionStatus: 1, showPrivileges: true });
  requireCheck(a?.authenticatedUsers?.length === 1 && a.authenticatedUsers[0].user === USER &&
    a.authenticatedUsers[0].db === 'admin' && a.authenticatedUserRoles?.length === 1 &&
    a.authenticatedUserRoles[0].role === 'read' && a.authenticatedUserRoles[0].db === DB, 'principal-or-role');
  const privileges = a.authenticatedUserPrivileges;
  requireCheck(Array.isArray(privileges) && privileges.length > 0 && privileges.every(p =>
    p.resource?.db === DB && typeof p.resource.collection === 'string' &&
    Object.keys(p.resource).every(k => k === 'db' || k === 'collection') &&
    Array.isArray(p.actions) && p.actions.length && p.actions.every(v => READ.has(v))) &&
    privileges.some(p => p.resource.collection === '' && p.actions.includes('find')), 'effective-privileges');
  report.checks.readOnlyIdentity = true;
  // No player access above this point. A snapshot session avoids comparing
  // different live moments; a snapshot error fails closed, never falls back.
  stage = 'snapshot';
  const db = client.db(DB);
  session = client.startSession({ snapshot: true, causalConsistency: false });
  const bsonEqual = (raw, projected) => BSON.serialize({ value: raw }).equals(BSON.serialize({ value: projected }));
  const safeSpecies = k => {
    const id = migrationAnimal(k) ?? (typeof k === 'string' && own(byId,k) ? k : null);
    return id && own(byId,id) ? id : 'unmapped';
  };
  const sumSpecies = rows => {
    const out = {};
    for (const [k,v] of rows) {
      const id = safeSpecies(k), n = qty(v);
      if (n !== null) out[id] = (out[id] ?? 0) + n;
    }
    return out;
  };
  const totals = { players: 0, legacyPlayers: 0, v2Players: 0, legacyWormEntries: 0, legacyWormQuantity: 0,
    priorQuarantineEntries: 0, projectedQuarantineEntries: 0, affectedPlayers: 0, newDuplicateSlots: 0,
    projectedPass: 0, review: 0, fail: 0, historicalGearIdsPresent: [] };
  const gearSeen = new Set(), owners = new Set();
  const issues = (row, ok, code) => { if (!ok && !row.issues.includes(code)) row.issues.push(code); };
  const auditGear = (u, raw, state, row, old) => {
    const result = {};
    for (const id of GEAR) {
      const stored = own(u.storedItems,id), uses = own(u.itemUses,id), equipped = (u.items ?? []).filter(x => x === id).length;
      const archive = state.legacyEquipment?.[id], previous = old?.legacyEquipment?.[id];
      if (!stored && !uses && !equipped && !archive) continue;
      gearSeen.add(id);
      const q = qty(u.storedItems?.[id]);
      const rawStored = !stored || !!archive?.stored && bsonEqual(raw.storedItems[id], archive.stored.raw);
      const rawUses = !uses || !!archive?.equipped && own(archive.equipped.durability,'raw') &&
        bsonEqual(raw.itemUses[id], archive.equipped.durability.raw);
      const hasQuarantine = (state.quarantine ?? []).some(x => x.key === id && ['items','storedItems','itemUses'].includes(x.area));
      const preservedArchive = !previous || Object.keys(previous).every(k => equal(previous[k],archive?.[k]));
      const quantityMatch = (!stored || q === 0 || (q !== null && archive?.stored?.quantity === q)) &&
        (!equipped || archive?.equipped?.slots?.length === equipped);
      result[id] = { originalStoredQuantity: q, originalEquipped: equipped, archivedStoredQuantity: qty(archive?.stored?.quantity) ?? 0,
        archivedEquipped: Array.isArray(archive?.equipped?.slots) ? archive.equipped.slots.length : 0, rawStoredBsonMatch: rawStored, rawDurabilityBsonMatch: rawUses,
        durabilityStatus: ['missing','recorded','unresolved'].includes(archive?.equipped?.durability?.status) ?
          archive.equipped.durability.status : 'not-archived', preservedArchive, quarantined: hasQuarantine };
      issues(row, preservedArchive, 'archive-overwrite');
      if (!old || !previous) {
        issues(row, quantityMatch || hasQuarantine, 'legacy-gear-quantity-unexplained');
        issues(row, (rawStored && rawUses) || hasQuarantine || (uses && !equipped && !stored), 'legacy-gear-raw-bson-unexplained');
      }
      if ((!quantityMatch || !rawStored || !rawUses) && !row.review.includes('legacy-gear-evidence')) row.review.push('legacy-gear-evidence');
    }
    return result;
  };
  const cursor = db.collection('users').find({}, { session, raw: true, batchSize: 25, maxTimeMS: 60000 }).sort({ _id: 1 });
  for await (const buffer of cursor) {
    requireCheck(Buffer.isBuffer(buffer) || buffer instanceof Uint8Array, 'raw-bson-required');
    const u = BSON.deserialize(buffer);
    const raw = BSON.deserialize(buffer, { promoteValues: false });
    const old = u.zooV2?.version === 2 ? u.zooV2 : null;
    const row = { row: ++totals.players, source: old ? 'v2' : 'legacy', issues: [], review: [] };
    if (typeof u.userId === 'string' && !owners.has(u.userId)) owners.add(u.userId);
    else issues(row,false,'invalid-or-duplicate-player-identity');
    totals[old ? 'v2Players' : 'legacyPlayers']++;
    const worms = entries(u.zoo).filter(([k]) => k === 'worm' || k === 'တီကောင်လေး (Common)');
    row.legacyWormEntries = worms.length;
    row.legacyWormQuantity = worms.reduce((a,[,v]) => a + (qty(v) ?? 0),0);
    totals.legacyWormEntries += row.legacyWormEntries; totals.legacyWormQuantity += row.legacyWormQuantity;
    if (worms.some(([,v]) => qty(v) === null)) row.review.push('malformed-worm-quantity');
    const before = BSON.serialize(raw);
    let result;
    try {
      result = migrateUser(u);
      const state = result.state;
      summarizeState(state);
      const audit = auditUser(u,state,result);
      row.quarantineBefore = old?.quarantine?.length ?? 0;
      row.quarantineAfter = state.quarantine?.length ?? 0;
      row.quarantineAreas = {};
      for (const q of state.quarantine ?? []) {
        const area = AREAS.includes(q.area) ? q.area : 'unknown';
        row.quarantineAreas[area] = (row.quarantineAreas[area] ?? 0) + 1;
      }
      totals.priorQuarantineEntries += row.quarantineBefore;
      totals.projectedQuarantineEntries += row.quarantineAfter;
      if (row.quarantineAfter) { totals.affectedPlayers++; row.review.push('unresolved-quarantine'); }
      row.originalAnimals = sumSpecies(entries(u.zoo));
      row.legacyWormDiscoveryEntries = (u.collectedAnimals ?? []).filter(k => migrationAnimal(k) === 'worm').length;
      row.projectedWormDiscovery = own(state.discoveries,'worm');
      if (!old) for (const k of u.collectedAnimals ?? []) {
        const id = migrationAnimal(k);
        if (id) issues(row,own(state.discoveries,id),'legacy-discovery-missing');
      }
      row.activeAnimals = sumSpecies(entries(state.owned));
      row.quarantinedAnimals = sumSpecies((state.quarantine ?? []).filter(q => q.area === 'zoo').map(q => [q.key,q.value]));
      if (!old) {
        for (const id of new Set([...Object.keys(row.originalAnimals), ...Object.keys(row.activeAnimals), ...Object.keys(row.quarantinedAnimals)])) {
          issues(row,(row.originalAnimals[id] ?? 0) === (row.activeAnimals[id] ?? 0) + (row.quarantinedAnimals[id] ?? 0),'legacy-animal-conservation');
        }
        const expectedGear = {};
        const add = (code,durability,n) => {
          const key = code + ':' + durability;
          expectedGear[key] = (expectedGear[key] ?? 0) + n;
        };
        for (const [id,v] of entries(u.storedItems)) {
          if (GEAR.includes(id)) continue;
          const item = findItemById(id), n = qty(v);
          if (item && n > 0) add(item.code,item.maxUses,n);
          else row.review.push('generic-gear-unresolved');
        }
        for (const id of u.items ?? []) {
          if (GEAR.includes(id)) continue;
          const item = findItemById(id), n = qty(u.itemUses?.[id] ?? item?.maxUses);
          if (item && n > 0) add(item.code,n,1);
          else row.review.push('generic-gear-unresolved');
        }
        const observedGear = {};
        const addObserved = (code,d,n) => { const k = code + ':' + d; observedGear[k] = (observedGear[k] ?? 0) + n; };
        for (const [code,stack] of entries(state.equipment)) for (const [d,n] of entries(stack)) addObserved(code,d,n);
        for (const gear of Object.values(state.equipped ?? {})) addObserved(gear.code,gear.durability,1);
        issues(row,equal(expectedGear,observedGear),'generic-gear-conservation');
      } else {
        for (const id of new Set([...Object.keys(old.owned ?? {}), ...Object.keys(state.owned ?? {}), ...Object.keys(result.repairedAnimals ?? {})])) {
          issues(row,(state.owned?.[id] ?? 0) === (old.owned?.[id] ?? 0) + (result.repairedAnimals?.[id] ?? 0),'v2-animal-overwrite');
        }
        for (const [id,meta] of entries(old.discoveries)) issues(row,equal(meta,state.discoveries?.[id]),'discovery-metadata-overwrite');
        for (const [code,stack] of entries(old.equipment)) for (const [d,n] of entries(stack))
          issues(row,(state.equipment?.[code]?.[d] ?? 0) >= n,'v2-equipment-loss');
        for (const [k,v] of entries(old)) {
          if (!['owned','discoveries','equipment','quarantine','legacyEquipment','migrationDuplicateSlots'].includes(k))
            issues(row,equal(v,state[k]),'v2-protected-state-overwrite');
        }
        for (const q of state.quarantine ?? []) {
          const original = (raw.zooV2?.quarantine ?? []).find(x => equal(BSON.deserialize(BSON.serialize(x)),q));
          if (original && !bsonEqual(original,q)) row.review.push('quarantine-bson-type-review');
        }
      }
      row.claimedRewardsBefore = old?.claimed?.length ?? 0;
      row.claimedRewardsProjected = state.claimed?.length ?? 0;
      issues(row,equal(old?.claimed ?? [],state.claimed ?? []),'claimed-reward-identity-change');
      row.protectedProgressUnchanged = !row.issues.includes('v2-protected-state-overwrite');
      row.balanceAndTopLevelProgressUntouched = equal(u.balance,audit.after.balance) &&
        equal(u.level,audit.after.level) && equal(u.exp,audit.after.exp) && equal(u.battleLevel,audit.after.battleLevel) &&
        equal(u.battleExp,audit.after.battleExp);
      issues(row,row.balanceAndTopLevelProgressUntouched,'top-level-progress');
      row.newDuplicateSlots = (state.migrationDuplicateSlots?.length ?? 0) - (old?.migrationDuplicateSlots?.length ?? 0);
      totals.newDuplicateSlots += row.newDuplicateSlots;
      issues(row,row.newDuplicateSlots >= 0,'duplicate-slot-history-loss');
      row.gear = auditGear(u,raw,state,row,old);
      const repeat = migrateUser({ ...u,zooV2:state });
      issues(row,equal(repeat.state,state),'projection-not-idempotent');
      issues(row,before.equals(BSON.serialize(raw)) && equal(u,BSON.deserialize(buffer)),'source-mutated-in-memory');
    } catch {
      row.issues.push('projection-or-audit-error');
    }
    row.review = [...new Set(row.review)];
    row.status = row.issues.length ? 'FAIL' : row.review.length ? 'REVIEW' : 'PROJECTED_PASS';
    totals[row.status === 'FAIL' ? 'fail' : row.status === 'REVIEW' ? 'review' : 'projectedPass']++;
    report.rows.push(row);
  }
  totals.historicalGearIdsPresent = GEAR.filter(id => gearSeen.has(id));
  report.totals = totals;
  report.historicalBaseline = { players:202, potentialQuarantineEntries:28, affectedPlayers:19, wormEntries:15, worms:717, historicalGearIds:7, duplicateTeamEntries:2 };
  report.comparison = { playerDelta:totals.players-202, legacyWormEntryDelta:totals.legacyWormEntries-15,
    legacyWormQuantityDelta:totals.legacyWormQuantity-717,
    note:'Legacy source fields can be stale on V2 players. Historical potential quarantine and current projected quarantine are not identical metrics.' };
  stage = 'cross-collection-audit';
  const cross = {};
  for (const name of ['animal_transactions','card_game_settlements','unique_instances','unique_ownership_history','animal_escrows','unique_allocations']) {
    cross[name] = await db.collection(name).countDocuments({}, { session, maxTimeMS: 60000 });
  }
  let unknownOwners=0, duplicateSerials=0;
  const serials=new Set();
  for await (const row of db.collection('unique_instances').find({}, { session, projection:{speciesId:1,serial:1,owner:1}, maxTimeMS:60000 })) {
    if (!owners.has(row.owner)) unknownOwners++;
    const key = JSON.stringify([row.speciesId,row.serial]);
    if (serials.has(key)) duplicateSerials++;
    serials.add(key);
  }
  let escrowReferences = true;
  try {
    // Same snapshot, using the candidate's own escrow invariant checker.
    await verifyEscrowReferences({ collection: name => ({
      find: (filter, options) => db.collection(name).find(filter,{...options,session}),
      countDocuments: (filter, options) => db.collection(name).countDocuments(filter,{...options,session})
    }) });
  } catch (e) {
    if (e?.code !== 'zoo-escrow-reconciliation-required') throw e;
    escrowReferences = false;
  }
  report.crossCollection = { counts:cross, unknownUniqueOwners:unknownOwners, duplicateUniqueSerials:duplicateSerials,
    escrowReferences, receiptPreservation:'Projection does not modify receipt collections; actual post-migration equality requires paused checkpoint verification.' };
  report.checks.snapshotCompleted = true;
  report.comparison.historicalBaselineReviewRequired = totals.players !== 202 || totals.legacyWormEntries !== 15 || totals.legacyWormQuantity !== 717;
  report.status = !totals.players || totals.fail || unknownOwners || duplicateSerials || !escrowReferences ? 'FAIL' :
    totals.review || report.comparison.historicalBaselineReviewRequired ? 'REVIEW_REQUIRED' : 'PROJECTED_PASS';
  if (report.status !== 'PROJECTED_PASS') process.exitCode = 2;
}
(async () => {
  try { await main(); }
  catch { report.status='BLOCKED'; report.blockedStage=stage; report.rows=[]; delete report.totals; delete report.crossCollection; process.exitCode=1; }
  finally {
    try { await session?.endSession(); await client?.close(); }
    catch { report.status='BLOCKED'; report.blockedStage='connection-cleanup'; report.rows=[]; delete report.totals; delete report.crossCollection; process.exitCode=1; }
    // Only fixed identifiers, anonymous rows, safe counts and booleans are emitted.
    fs.writeFileSync(out, JSON.stringify(report,null,2)+'\n', { mode:0o600, flag:'wx' });
    console.log('Production preflight: '+report.status+(report.blockedStage?' ('+report.blockedStage+')':''));
  }
})().catch(() => { console.error('Production preflight: report unavailable'); process.exitCode=1; });
