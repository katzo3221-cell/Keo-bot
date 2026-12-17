'use strict';

// Preload the real entry point only against the isolated process-test replica.
const uri = process.env.ZOO_TEST_MONGO_URI;
const name = process.env.CARD_SHUTDOWN_DB;
if (!process.send || !/^zoo_v2_races_[a-f\d]{32}$/.test(name ?? '') ||
    !/^mongodb:\/\/(?:127\.0\.0\.1|localhost):27017\/zoo_v2_test\?replicaSet=rs0(?:&directConnection=true)?$/.test(uri ?? '') ||
    process.env.MONGO_URI !== uri || process.env.DISCORD_TOKEN !== 'isolated-card-shutdown') {
  throw Error('Card shutdown fixture requires disposable loopback MongoDB');
}
const mongoose = require('mongoose');
const { Client, REST } = require('discord.js');
const { User } = require('../../models/User');
const { settleCard } = require('../../utils/cardSettlement');
const { SkmSession } = require('../../utils/skmSessions');
const { activeGambling, processingUsers } = require('../../utils/gamblingState');
require('dotenv').config = () => ({ parsed: {} });
const connect = mongoose.connect.bind(mongoose);
mongoose.connect = (address, options) => {
  if (address !== uri) throw Error('Blocked database target');
  return connect(address, { ...options, dbName: name });
};
REST.prototype.request = async () => { throw Error('Live Discord disabled'); };
globalThis.fetch = async () => { throw Error('External HTTP disabled'); };
Client.prototype.login = async function (token) {
  if (token !== 'isolated-card-shutdown') throw Error('Live Discord disabled');
  const request = JSON.parse(process.env.CARD_SHUTDOWN_REQUEST);
  const uid = request.actor;
  processingUsers.add(uid);
  const session = new SkmSession(uid, activeGambling.acquire(uid), 'bj', 'en');
  session.beginSettlement();
  const pending = new Promise(resolve => process.once('message', packet => {
    if (packet.type === 'resolve-commit') resolve();
  }));
  const facade = { db: { db: User.db.db, transaction: async (fn, options) => {
    await User.db.transaction(fn, options);
    process.send({ phase: 'committed' });
    await pending;
    throw Object.assign(Error('synthetic lost commit response'), { code: 91 });
  } }, findOne: User.findOne.bind(User), updateOne: User.updateOne.bind(User) };
  // Return from login so the real shutdown path can await startup independently.
  void (async () => {
    try {
      const result = await settleCard(facade, request);
      process.send({ phase: 'settled', result, lockHeld: activeGambling.has(uid),
        connected: mongoose.connection.readyState === 1 });
    } finally {
      session.close();
      processingUsers.delete(uid);
      process.disconnect();
    }
  })().catch(error => { console.error(error.code || error.name); process.exitCode = 1; });
  return token;
};
