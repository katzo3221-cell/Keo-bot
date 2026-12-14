'use strict';

const { readFile, writeFile } = require('node:fs/promises');
const { mongo: { MongoClient } } = require('mongoose');
const cutover = require('../utils/zoo/cutover');

async function connect(uri, name) {
  if (!uri || !name) throw new cutover.CutoverError('explicit-zoo-target-required');
  const client = await new MongoClient(uri, { serverSelectionTimeoutMS: 5000 }).connect();
  return { client, db: client.db(name) };
}

async function main() {
  const [command, value, extra] = process.argv.slice(2);
  if (extra !== undefined || !['prepare', 'pause', 'checkpoint', 'activate', 'verify-restore', 'activate-restored'].includes(command) ||
      (command !== 'prepare' && !value)) throw new cutover.CutoverError('invalid-zoo-cutover-command');
  const target = await connect(process.env.ZOO_ADMIN_URI, process.env.ZOO_ADMIN_DB);
  let source;
  try {
    let result;
    if (command === 'prepare') result = await cutover.prepare(target.db);
    else if (command === 'pause') result = await cutover.pause(target.db, value);
    else if (command === 'checkpoint') {
      result = await cutover.checkpoint(target.db);
      await writeFile(value, JSON.stringify(result, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      result = { id: result.id, generation: result.generation, collections: Object.keys(result.collections).length };
    } else {
      const expected = JSON.parse(await readFile(value, 'utf8'));
      if (command === 'activate') result = await cutover.activate(target.db, expected);
      else {
        const sourceUri = process.env.ZOO_SOURCE_URI;
        const sourceName = process.env.ZOO_SOURCE_DB;
        if (!sourceName) throw new cutover.CutoverError('zoo-authoritative-source-required');
        source = !sourceUri || sourceUri === process.env.ZOO_ADMIN_URI
          ? { db: target.client.db(sourceName), client: target.client }
          : await connect(sourceUri, sourceName);
        // Verify mode also accepts an independently connected source.
        const hello = client => client.db('admin').command({ hello: 1 });
        const [from, to] = await Promise.all([hello(source.client), hello(target.client)]);
        if (source.db.databaseName === target.db.databaseName &&
            JSON.stringify((from.hosts ?? [from.me]).sort()) === JSON.stringify((to.hosts ?? [to.me]).sort())) {
          throw new cutover.CutoverError('zoo-authoritative-source-required');
        }
        if (command === 'verify-restore') {
          const verified = await cutover.verifyRestore(source.db, target.db, expected);
          result = { verified: true, id: verified.id, generation: verified.generation };
        } else result = await cutover.activateRestored(source.db, target.db, expected);
      }
    }
    process.stdout.write(JSON.stringify(result) + '\n');
  } finally {
    if (source && source.client !== target.client) await source.client.close();
    await target.client.close();
  }
}
main().catch(error => {
  process.stderr.write(`Zoo cutover stopped [${error instanceof cutover.CutoverError ? error.code : error.name}]\n`);
  process.exitCode = 1;
});
