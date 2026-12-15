'use strict';

// Substitutes the Discord transport only. The regular entry point registers and
// handles all commands, runs the health endpoint and starts the real workers.
const { EventEmitter } = require('node:events');
const { getHeapStatistics } = require('node:v8');
const { Client } = require('discord.js');

const uri = process.env.MONGO_URI;
if (!process.send || process.env.DISCORD_TOKEN !== 'isolated-benchmark' ||
    !/^mongodb:\/\/127\.0\.0\.1:27017\/zoo_load_[a-f0-9]+\?replicaSet=rs0&directConnection=true$/.test(uri ?? '')) {
  throw new Error('Benchmark transport requires a synthetic token and loopback test database');
}

globalThis.fetch = async () => { throw new Error('External HTTP is disabled in the benchmark'); };
let client;

Client.prototype.login = async function login() {
  client = this;
  this.user = { id: '0', tag: 'Keo benchmark' };
  this.emit('clientReady', this);
  process.send({ phase: 'ready' });
  return 'isolated-benchmark';
};
Client.prototype.isReady = () => Boolean(client);

process.on('message', async ({ type, request, id, actor, content, mentions = [] }) => {
  if (type === 'sample') {
    process.send({ request, ...process.memoryUsage(), cpu: process.cpuUsage(),
      heapPhysical: getHeapStatistics().total_physical_size, resources: process.getActiveResourcesInfo() });
    return;
  }
  if (type === 'shutdown') {
    const mongoose = require('mongoose');
    await mongoose.disconnect();
    process.exit(0);
  }
  if (type !== 'command' || !client) return;
  let first;
  let last;
  let question = false;
  let png = 0;
  const started = performance.now();
  async function reply(body) {
    first ??= performance.now();
    last = typeof body === 'string' ? body : body.embeds?.[0]?.title ?? body.content;
    png += body.files?.length ?? 0;
    const components = body.components?.flatMap(row => row.components ?? []) ?? [];
    const choices = components.map(item => item.custom_id);
    return {
      edit: async () => {},
      createMessageComponentCollector() {
        const collector = new EventEmitter();
        collector.stop = () => collector.emit('end');
        if (choices.includes('quiz_0')) {
          question = true;
          queueMicrotask(() => collector.emit('collect', {
            user: { id: actor }, customId: 'quiz_0', deferUpdate: async () => {},
          }));
        }
        return collector;
      },
    };
  }
  const user = { id: actor, username: 'Fixture', bot: false };
  const message = { id, content, author: user, client, guildId: 'fixture', reply,
    channel: { send: reply }, mentions: { users: { first: () => mentions[0] && { id: mentions[0], username: 'Fixture' } } } };
  try {
    await Promise.all(client.listeners('messageCreate').map(listener => listener(message)));
    process.send({ request, firstMs: first === undefined ? null : first - started, fullMs: performance.now() - started,
      reply: last, question, png });
  } catch (error) {
    process.send({ request, error: error.code ?? error.name });
  }
});
