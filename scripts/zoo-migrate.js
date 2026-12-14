'use strict';

const mongoose = require('mongoose');
const { once } = require('node:events');
const { migrateUser, auditUser } = require('../utils/zoo/migration');

async function main() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--apply')) throw new Error('Usage: node scripts/zoo-migrate.js [--apply]');
  const apply = args[0] === '--apply';
  const uri = process.env.ZOO_MIGRATION_URI;
  const database = process.env.ZOO_MIGRATION_DB;
  if (!uri || !database) throw new Error('Set ZOO_MIGRATION_URI and ZOO_MIGRATION_DB for the isolated migration target');
  await mongoose.connect(uri, { dbName: database, autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 5000 });
  try {
    const users = mongoose.connection.db.collection('users');
    let checked = 0;
    let written = 0;
    for await (const user of users.find({})) {
      checked++;
      const { state, changed } = migrateUser(user);
      // V1 stays intact. Application writes must be quiesced before a write migration.
      if (apply && changed) {
        const write = await users.updateOne({ _id: user._id, zooV2: { $exists: false } }, { $set: { zooV2: state } });
        if (write.modifiedCount !== 1) throw new Error('User changed during migration; stop writers before retrying');
        written++;
      }
      const report = JSON.stringify({ changed, ...auditUser(user, state) });
      if (!process.stdout.write(report + '\n')) await once(process.stdout, 'drain');
    }
    process.stderr.write(`Zoo migration: ${apply ? 'apply' : 'dry run'} | checked ${checked} | written ${written}\n`);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch(error => {
  const safe = error.message?.startsWith('Usage:') || error.message?.startsWith('Set ZOO_') ||
    error.message?.startsWith('User changed');
  process.stderr.write(`Zoo migration stopped: ${safe ? error.message : error.name}\n`);
  process.exitCode = 1;
});
