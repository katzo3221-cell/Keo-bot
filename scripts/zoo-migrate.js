'use strict';

const mongoose = require('mongoose');
const { once } = require('node:events');
const { migrateUser, auditUser, summarizeState, migrationAnimal } = require('../utils/zoo/migration');
const { isLegacyEquipment } = require('../utils/zoo/legacyEquipment');
const { byId } = require('../data/zoo/catalog');
const { control, fenceWrite, sessionTransaction, CutoverError } = require('../utils/zoo/cutover');

function project(user) {
  const { state, ...repair } = migrateUser(user);
  const totals = summarizeState(state);
  const refresh = Object.entries(totals).some(([key, value]) => user[key] !== value);
  return { state, ...repair, refresh, totals };
}

const canonical = key => Object.hasOwn(byId, key) ? key : migrationAnimal(key) ?? 'unmapped';
const quarantineAreas = new Set(['zoo', 'discovery', 'items', 'storedItems', 'itemUses', 'battleTeam']);

function reportRow(user, result, row) {
  const { before, after, migration } = auditUser(user, result.state, result);
  return {
    row, changed: result.changed || result.refresh,
    before: { ...before, team: before.team.map(canonical) },
    after: { ...after, team: (after.team ?? []).map(canonical), quarantined: (after.quarantined ?? []).map(({ area, key }) => ({
      area: quarantineAreas.has(area) ? area : 'unknown', key: isLegacyEquipment(key) ? key : canonical(key),
    })) },
    migration: { ...migration, canonicalDiscoveries: migration.canonicalDiscoveries.map(canonical) },
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--apply')) throw new Error('Usage: node scripts/zoo-migrate.js [--apply]');
  const apply = args[0] === '--apply';
  const uri = process.env.ZOO_MIGRATION_URI;
  const database = process.env.ZOO_MIGRATION_DB;
  if (!uri || !database) throw new Error('Set ZOO_MIGRATION_URI and ZOO_MIGRATION_DB for the isolated migration target');
  await mongoose.connect(uri, { dbName: database, autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 5000 });
  try {
    const db = mongoose.connection.db;
    const users = db.collection('users');
    if (apply && (await control(db))?.phase !== 'paused') throw new CutoverError('zoo-pause-required');
    let checked = 0;
    let written = 0;
    for await (const original of users.find({})) {
      checked++;
      let user = original;
      let result = project(user);
      if (apply && (result.changed || result.refresh)) {
        const committed = await sessionTransaction(db, async session => {
          const current = await users.findOne({ _id: original._id }, { session });
          if (!current) throw new CutoverError('zoo-migration-source-changed');
          const planned = project(current);
          if (planned.changed || planned.refresh) {
            await fenceWrite(db, current.userId, session, 'paused');
            await users.updateOne({ _id: current._id }, {
              $set: { ...(planned.changed ? { zooV2: planned.state } : {}), ...planned.totals },
            }, { session });
          }
          return { current, planned };
        });
        ({ current: user, planned: result } = committed);
        if (result.changed || result.refresh) written++;
      }
      const report = JSON.stringify(reportRow(user, result, checked));
      if (!process.stdout.write(report + '\n')) await once(process.stdout, 'drain');
    }
    process.stderr.write(`Zoo migration: ${apply ? 'apply' : 'dry run'} | checked ${checked} | written ${written}\n`);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch(error => {
  const safe = error.message?.startsWith('Usage:') || error.message?.startsWith('Set ZOO_');
  process.stderr.write(`Zoo migration stopped: ${safe ? error.message : error instanceof CutoverError ? error.code : error.name}\n`);
  process.exitCode = 1;
});
