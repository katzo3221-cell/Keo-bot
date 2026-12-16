'use strict';

const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { join } = require('node:path');
const { mongo: { MongoClient } } = require('mongoose');
const cutover = require('../../utils/zoo/cutover');

const { StagingError, hostedTarget, verifyHostedRoles, hostedApproval, runHostedDatabase,
  hostedMongoStep, hostedMongoDiagnostic } = require('./zoo-hosted-db');

const snowflake = /^[0-9]{17,20}$/;
const databaseName = /^zoo_stage_[a-z0-9_]{1,32}$/;
const stamp = 'synthetic-zoo-staging-v1';
const replica = 'rsZooStage';

function stageTarget(database = 'zoo_stage_live') {
  if (!databaseName.test(database)) throw new StagingError('Staging database name must start with zoo_stage_');
  return `mongodb://127.0.0.1:27217/${database}?replicaSet=${replica}&directConnection=true`;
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

async function runLocalDatabase(client, database, action) {
  const hello = await client.db('admin').command({ hello: 1 });
  if (hello.setName !== replica || !hello.isWritablePrimary ||
      hello.hosts?.length !== 1 || hello.hosts[0] !== 'localhost:27217') {
    throw new StagingError('Expected the dedicated staging replica-set primary');
  }
  const db = client.db(database);
  const provenance = db.collection('zoo_stage_provenance');
  const existing = await provenance.findOne({ _id: stamp });
  if (action === 'prepare' && !existing) {
    if (await db.listCollections().hasNext()) throw new StagingError('Prepare requires an empty staging database');
    await provenance.insertOne({ _id: stamp, createdAt: new Date() });
  } else if (!existing) throw new StagingError('Staging provenance marker is missing');

  if (action === 'prepare') return cutover.prepare(db);
  if (action === 'activate-core') return cutover.activate(db, await cutover.checkpoint(db));
  const marker = await cutover.control(db);
  await cutover.assertStartup(db, true, marker?.id);
  return marker;
}

async function serveHostedHealth(port) {
  const server = createServer((request, response) => {
    const ready = request.url === '/' && ['GET', 'HEAD'].includes(request.method);
    response.writeHead(ready ? 200 : 404, { 'Content-Type': 'text/plain' });
    response.end(ready ? 'Staging database ready\n' : 'Not found\n');
  });
  server.listen(port, '0.0.0.0');
  await once(server, 'listening');
  return server;
}

async function main() {
  const [action, extra] = process.argv.slice(2);
  const hosted = ['prepare-hosted', 'activate-hosted-core', 'start-hosted-core'].includes(action);
  if (extra || (!hosted && !['prepare', 'activate-core', 'start-core'].includes(action))) {
    throw new StagingError('Usage: node scripts/staging/zoo-stage.js prepare|activate-core|start-core|prepare-hosted|activate-hosted-core|start-hosted-core');
  }
  const localDatabase = process.env.ZOO_STAGE_DB ?? 'zoo_stage_live';
  const target = hosted ? hostedTarget(process.env) :
    { database: localDatabase, uri: stageTarget(localDatabase), setName: replica, port: '0' };
  const approval = hosted ? hostedApproval(action, process.env) : null;
  const { database, uri, setName, port } = target;
  const starts = action === 'start-core' || action === 'start-hosted-core';
  if (starts && !process.env.ZOO_STAGE_BOT_TOKEN) throw new StagingError('Dedicated test bot token is required');
  const connect = () => new MongoClient(uri, { serverSelectionTimeoutMS: 5000 }).connect();
  const client = await (hosted ? hostedMongoStep('connect-and-authenticate', connect) : connect());
  let marker;
  try {
    marker = hosted ? await runHostedDatabase(client, target, action, approval) :
      await runLocalDatabase(client, database, action);
  } finally {
    await client.close();
  }
  if (!starts) {
    if (hosted) await serveHostedHealth(port);
    console.log(JSON.stringify({ database, replica: setName, phase: marker.phase, id: marker.id,
      ...(hosted ? { generation: marker.generation } : {}) }));
    return;
  }

  const { token, guild, owner } = await verifyBot(process.env);
  const args = ['--require', join(__dirname, 'zoo-stage-scope.cjs'), join(__dirname, '..', '..', 'index.js')];
  const env = { PATH: process.env.PATH, PORT: String(port), DISCORD_TOKEN: token, OWNER_ID: owner, MONGO_URI: uri,
    ZOO_DISCORD_EMOJI_MANIFEST: process.env.ZOO_DISCORD_EMOJI_MANIFEST ?? '',
    ZOO_STAGE_DB: database, ZOO_STAGE_GUILD_ID: guild, ZOO_CUTOVER_ID: marker.id, ZOO_V2_ENABLED: '1',
    ZOO_V2_FINAL: '0', ZOO_V2_RANKED: '0', ZOO_V2_BOSS: '0', ZOO_V2_TOURNAMENT: '0' };
  // Render's Node runtime can replace the preflight process after it closes its
  // MongoDB client. The isolated child environment and startup checks are identical.
  if (hosted && typeof process.execve === 'function') return process.execve(process.execPath, [process.execPath, ...args], env);
  const bot = spawn(process.execPath, args, { stdio: 'inherit', env });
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
  const diagnostic = hostedMongoDiagnostic(error);
  const safeReason = error instanceof cutover.CutoverError ? error.code :
    error instanceof StagingError ? error.message : null;
  console.error('Staging operation stopped', diagnostic ? JSON.stringify({ ...diagnostic, ...(safeReason ? { reason: safeReason } : {}) }) :
    safeReason ?? 'Unexpected error');
  process.exitCode = 1;
});
module.exports = { stageTarget, hostedTarget, verifyHostedRoles, permitsGuildEvent, verifyBot, serveHostedHealth };
