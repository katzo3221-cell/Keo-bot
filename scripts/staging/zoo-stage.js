'use strict';

const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { join } = require('node:path');
const { mongo: { MongoClient } } = require('mongoose');
const cutover = require('../../utils/zoo/cutover');

class StagingError extends Error {}

const snowflake = /^[0-9]{17,20}$/;
const stamp = 'synthetic-zoo-staging-v1';
const replica = 'rsZooStage';

function stageTarget(database = 'zoo_stage_live') {
  if (!/^zoo_stage_[a-z0-9_]{1,32}$/.test(database)) throw new StagingError('Staging database name must start with zoo_stage_');
  return `mongodb://127.0.0.1:27217/${database}?replicaSet=${replica}&directConnection=true`;
}

function permitsGuildEvent(guild, event, value) {
  return !['messageCreate', 'interactionCreate'].includes(event) || value?.guildId === guild;
}

async function verifyBot(environment, request = fetch) {
  const { ZOO_STAGE_BOT_TOKEN: token, ZOO_STAGE_BOT_ID: bot, ZOO_PRODUCTION_BOT_ID: production,
    ZOO_STAGE_GUILD_ID: guild, ZOO_STAGE_OWNER_ID: owner } = environment;
  if (!token || ![bot, production, guild, owner].every(value => snowflake.test(value ?? '')) || bot === production) {
    throw new StagingError('Provide the dedicated bot token and distinct staging and production bot IDs, plus staging guild and owner IDs');
  }
  async function run(endpoint) {
    const response = await request(`https://discord.com/api/v10${endpoint}`, {
      headers: { Authorization: `Bot ${token}` }, signal: AbortSignal.timeout(5000), redirect: 'error',
    });
    if (!response.ok) throw new StagingError(`Discord staging verification failed with HTTP ${response.status}`);
    return response.json();
  }
  const identity = await run('/users/@me');
  if (!identity.bot || identity.id !== bot || identity.id === production) throw new StagingError('Discord token belongs to the wrong bot');
  const guilds = await run('/users/@me/guilds?limit=200');
  if (!Array.isArray(guilds) || guilds.length !== 1 || guilds[0].id !== guild) {
    throw new StagingError('The staging bot must be installed only in the specified private guild');
  }
  return { token, guild, owner };
}

async function main() {
  const [action, extra] = process.argv.slice(2);
  if (extra || !['prepare', 'activate-core', 'start-core'].includes(action)) {
    throw new StagingError('Usage: node scripts/staging/zoo-stage.js prepare|activate-core|start-core');
  }
  const database = process.env.ZOO_STAGE_DB ?? 'zoo_stage_live';
  const uri = stageTarget(database);
  const client = await new MongoClient(uri, { serverSelectionTimeoutMS: 5000 }).connect();
  let marker;
  try {
    const hello = await client.db('admin').command({ hello: 1 });
    if (hello.setName !== replica || !hello.isWritablePrimary || hello.hosts?.length !== 1 ||
        hello.hosts[0] !== 'localhost:27217') throw new StagingError('Expected only the dedicated single-member staging replica set');
    const db = client.db(database);
    const provenance = db.collection('zoo_stage_provenance');
    const existing = await provenance.findOne({ _id: stamp });
    if (action === 'prepare' && !existing) {
      if (await db.listCollections().hasNext()) throw new StagingError('Prepare requires an empty staging database');
      await provenance.insertOne({ _id: stamp, createdAt: new Date() });
    } else if (!existing) throw new StagingError('Staging provenance marker is missing');

    if (action === 'prepare') marker = await cutover.prepare(db);
    else if (action === 'activate-core') marker = await cutover.activate(db, await cutover.checkpoint(db));
    else {
      marker = await cutover.control(db);
      await cutover.assertStartup(db, true, marker?.id);
    }
  } finally {
    await client.close();
  }
  if (action !== 'start-core') {
    console.log(JSON.stringify({ database, replica, phase: marker.phase, id: marker.id }));
    return;
  }

  const { token, guild, owner } = await verifyBot(process.env);
  const bot = spawn(process.execPath, ['--require', join(__dirname, 'zoo-stage-scope.cjs'),
    join(__dirname, '..', '..', 'index.js')], {
    stdio: 'inherit',
    env: { PATH: process.env.PATH, PORT: '0', DISCORD_TOKEN: token, OWNER_ID: owner, MONGO_URI: uri,
      ZOO_STAGE_DB: database, ZOO_STAGE_GUILD_ID: guild, ZOO_CUTOVER_ID: marker.id, ZOO_V2_ENABLED: '1',
      ZOO_V2_FINAL: '0', ZOO_V2_RANKED: '0', ZOO_V2_BOSS: '0', ZOO_V2_TOURNAMENT: '0' },
  });
  const stop = signal => bot.kill(signal);
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const [code, signal] = await once(bot, 'exit');
    process.exitCode = code ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1);
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

if (require.main === module) main().catch(error => {
  // Diagnostics for MongoDB and Discord must not echo credentials or URIs.
  console.error('Staging operation stopped', error instanceof cutover.CutoverError ? error.code :
    error instanceof StagingError ? error.message : error.name);
  process.exitCode = 1;
});
module.exports = { stageTarget, permitsGuildEvent, verifyBot };
