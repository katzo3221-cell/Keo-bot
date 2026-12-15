'use strict';

const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { join } = require('node:path');
const { mongo: { MongoClient } } = require('mongoose');
const cutover = require('../../utils/zoo/cutover');

class StagingError extends Error {}

const snowflake = /^[0-9]{17,20}$/;
const databaseName = /^zoo_stage_[a-z0-9_]{1,32}$/;
const dnsName = /^(?:[a-z0-9][a-z0-9-]*\.)+[a-z][a-z0-9-]+$/i;
const stamp = 'synthetic-zoo-staging-v1';
const replica = 'rsZooStage';

function stageTarget(database = 'zoo_stage_live') {
  if (!databaseName.test(database)) throw new StagingError('Staging database name must start with zoo_stage_');
  return `mongodb://127.0.0.1:27217/${database}?replicaSet=${replica}&directConnection=true`;
}

function hostedTarget(environment) {
  if (environment.ZOO_STAGE_HOSTED_APPROVED !== '1') throw new StagingError('Hosted staging approval gate is closed');
  const database = environment.ZOO_STAGE_DB;
  const host = environment.ZOO_STAGE_MONGO_HOST?.toLowerCase();
  const production = environment.ZOO_PRODUCTION_MONGO_HOST?.toLowerCase();
  const setName = environment.ZOO_STAGE_REPLICA;
  const port = Number(environment.PORT);
  if (!databaseName.test(database ?? '') || !dnsName.test(host ?? '') || !dnsName.test(production ?? '') || host === production ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(setName ?? '') || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new StagingError('Hosted staging requires a pinned separate MongoDB hostname, staging database and replica identity, and valid PORT');
  }
  let address;
  try { address = new URL(environment.ZOO_STAGE_MONGO_URI); }
  catch { throw new StagingError('Supply the dedicated staging MongoDB SRV credential'); }
  const allowed = new Set(['retrywrites', 'w', 'appname', 'authsource', 'tls']);
  const seen = new Set();
  const optionsSafe = [...address.searchParams].every(([key, value]) => {
    key = key.toLowerCase();
    if (!allowed.has(key) || seen.has(key)) return false;
    seen.add(key);
    return key !== 'tls' || value === 'true';
  });
  if (address.protocol !== 'mongodb+srv:' || address.hostname.toLowerCase() !== host || address.port ||
      address.pathname !== `/${database}` || !address.username || !address.password || address.hash || !optionsSafe) {
    throw new StagingError('Staging MongoDB credential must target the pinned TLS SRV host and staging database');
  }
  return { database, setName, port: String(port), uri: address.toString() };
}

function verifyHostedRoles(status, database) {
  const roles = status?.authInfo?.authenticatedUserRoles;
  if (status?.authInfo?.authenticatedUsers?.length !== 1 || roles?.length !== 1 || roles[0].db !== database || roles[0].role !== 'readWrite') {
    throw new StagingError('Hosted staging requires a single readWrite role scoped to the staging database');
  }
}

function permitsGuildEvent(guild, event, value) {
  return !['messageCreate', 'interactionCreate'].includes(event) || value?.guildId === guild;
}

async function verifyBot(environment, request = fetch) {
  const { ZOO_STAGE_BOT_TOKEN: token, ZOO_STAGE_BOT_ID: bot, ZOO_PRODUCTION_BOT_ID: production,
    ZOO_STAGE_GUILD_ID: guild, ZOO_STAGE_OWNER_ID: owner, ZOO_STAGE_SECOND_TESTER_ID: tester } = environment;
  if (!token || ![bot, production, guild, owner, tester].every(value => snowflake.test(value ?? '')) ||
      bot === production || owner === tester) {
    throw new StagingError('Provide the dedicated bot token and distinct bot IDs, guild ID, owner ID and second tester ID');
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
  if (extra || !['prepare', 'activate-core', 'start-core', 'start-hosted-core'].includes(action)) {
    throw new StagingError('Usage: node scripts/staging/zoo-stage.js prepare|activate-core|start-core|start-hosted-core');
  }
  const hosted = action === 'start-hosted-core';
  const localDatabase = process.env.ZOO_STAGE_DB ?? 'zoo_stage_live';
  const { database, uri, setName, port } = hosted ? hostedTarget(process.env) :
    { database: localDatabase, uri: stageTarget(localDatabase), setName: replica, port: '0' };
  const starts = action === 'start-core' || hosted;
  if (starts && !process.env.ZOO_STAGE_BOT_TOKEN) throw new StagingError('Dedicated test bot token is required');
  const client = await new MongoClient(uri, { serverSelectionTimeoutMS: 5000 }).connect();
  let marker;
  try {
    const hello = await client.db('admin').command({ hello: 1 });
    if (hello.setName !== setName || !hello.isWritablePrimary ||
        (!hosted && (hello.hosts?.length !== 1 || hello.hosts[0] !== 'localhost:27217'))) {
      throw new StagingError('Expected the dedicated staging replica-set primary');
    }
    const db = client.db(database);
    if (hosted) verifyHostedRoles(await db.command({ connectionStatus: 1 }), database);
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
  if (!starts) {
    console.log(JSON.stringify({ database, replica, phase: marker.phase, id: marker.id }));
    return;
  }

  const { token, guild, owner } = await verifyBot(process.env);
  const bot = spawn(process.execPath, ['--require', join(__dirname, 'zoo-stage-scope.cjs'),
    join(__dirname, '..', '..', 'index.js')], {
    stdio: 'inherit',
    env: { PATH: process.env.PATH, PORT: port, DISCORD_TOKEN: token, OWNER_ID: owner, MONGO_URI: uri,
      ZOO_DISCORD_EMOJI_MANIFEST: process.env.ZOO_DISCORD_EMOJI_MANIFEST ?? '',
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
module.exports = { stageTarget, hostedTarget, verifyHostedRoles, permitsGuildEvent, verifyBot };
