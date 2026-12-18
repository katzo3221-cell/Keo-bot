// Deterministic, audit-only fixture: construct ledger and final states without dispatching gameplay.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { MongoClient } = require('mongoose').mongo;
const { seed, ownedFixture } = require('./zoo-perf-fixture.cjs');
const { fromEnvironment, verifyTarget } = require('./zoo-perf-target.cjs');

async function prepare(db, target) {
  assert.equal(await db.listCollections().hasNext(), false);
  await seed(db, target, 192);
  await verifyTarget(db, target);
  const groups = [['hunt', 2873], ['battle-pve', 1691], ['equip', 438], ['battle-team', 137], ['hunt', 2]];
  const schedule = [];
  const outcome = { winner: 0, rounds: 12, teams: [[{ id: 'ant', hp: 8, maxHp: 15 }], [{ id: 'bee', hp: 0, maxHp: 10 }]] };
  for (const [kind, n] of groups) {
    const batch = [];
    for (let i = 0; i < n; ++i) {
      const id = 'zoo:perf-' + String(schedule.length + 1).padStart(7, '0');
      const actor = ownedFixture(kind === 'equip' ? 1 : 0);
      const result = { hunt: { caught: ['ant'] }, equip: { code: '011', durability: 20 },
        'battle-team': { team: ['ant','bee','snail'] }, 'battle-pve': { outcome } }[kind];
      batch.push({ _id: id, actor, kind, mintedCoins: 0, burnedCoins: kind === 'hunt' ? 10 : 0, result });
      schedule.push({ id, actor, kind, accepted: true });
    }
    await db.collection('animal_transactions').insertMany(batch);
    if (kind === 'battle-pve') {
      await db.collection('battle_records').insertMany(batch.map(({ _id }) => ({ _id, outcome })));
      await db.collection('battle_replays').insertMany(batch.map(({ _id }) => ({ _id })));
    }
  }
  const users = db.collection('users');
  await users.updateOne({ userId: ownedFixture(0) }, { $inc: { balance: -28750, 'zooV2.owned.ant': 2875 },
    $set: { 'zooV2.totalHunts': 2875, 'zooV2.totalAnimalRolls': 2875, 'zooV2.equipped': {},
      'zooV2.pity': { L: 2875, M: 2875, DV: 2875 } } });
  const slot = require('../../utils/zoo/rules').equipment['011'].type;
  await users.updateOne({ userId: ownedFixture(1) }, { $set: { 'zooV2.equipment.011.20': 1,
    ['zooV2.equipped.' + slot]: { code: '011', durability: 20 } } });
  return { schedule, normalOperationIds: schedule.slice(0, -2).map(row => row.id),
    proofOperationIds: [schedule[2873].id, schedule.at(-1).id], drop: true };
}

(async () => {
  assert.equal(process.env.KEO_PERF_MODE, 'local');
  const target = fromEnvironment(process.env);
  const client = await new MongoClient(target.uri).connect();
  try {
    const db = client.db(target.database);
    if (process.argv[2] === 'verify-cleanup') {
      assert.equal(await db.listCollections().hasNext(), false);
    } else {
      await fs.writeFile(process.argv[2], JSON.stringify(await prepare(db, target)), { flag: 'wx' });
    }
  } finally { await client.close(); }
})().catch(error => { console.error('Synthetic audit setup failed', error.name, error.code); process.exitCode = 1; });
