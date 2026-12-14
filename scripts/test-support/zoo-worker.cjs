'use strict';

// This worker is only a fixture. It never accepts a non-loopback URI.
const mongoose = require('mongoose');
const { User } = require('../../models/User');
const hunt = require('../../utils/zoo/hunting');
const trade = require('../../utils/zoo/trading');
const unique = require('../../utils/zoo/unique');
const { playerOperation, savePlayer } = require('../../utils/zoo/store');

const uri = process.env.ZOO_TEST_MONGO_URI;
const name = process.argv[2];
if (!process.send || !/^zoo_v2_races_[a-f\d]{32}$/.test(name ?? '') ||
    !/^mongodb:\/\/(?:127\.0\.0\.1|localhost):27017\/zoo_v2_test\?replicaSet=rs0(?:&directConnection=true)?$/.test(uri ?? '')) {
  throw new Error('Zoo workers require a disposable test database');
}

const methods = {
  hunt: hunt.hunt, sell: hunt.sell, claim: hunt.claimCollection, craft: unique.craft,
  tradeStep: trade.tradeStep, close: trade.close, purchase: trade.purchase, bid: trade.bid,
  async walletDaily(action) {
    const daily = require('../../commands/economy/wallet').find(command => command.names.includes('daily'));
    return daily.execute({ author: { id: action.actor, username: 'Fixture' }, reply: content => content });
  },
  async quest(action, ready) {
    const [quest] = require('../../commands/utility/quest');
    const user = await User.findOne({ userId: action.actor });
    await ready();
    return quest.execute({ author: { id: action.actor }, reply: content => content }, ['claim'], user);
  },
  async debit(action, ready, beforeCommit) {
    return playerOperation({ ...action, kind: 'crash-debit-fixture' }, async (user, _state, { session }) => {
      user.balance -= 321;
      if (beforeCommit) {
        await savePlayer(user, session);
        await ready();
      }
      return { result: { balance: user.balance }, burnedCoins: 321 };
    });
  },
};

async function main() {
  await mongoose.connect(uri, { dbName: name, autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 5000 });
  const gates = new Map();
  process.on('message', async message => {
    const { request, op, input = [], park } = message;
    if (op === 'continue') return gates.get(request)?.();
    const ready = () => new Promise(resolve => {
      gates.set(request, resolve);
      process.send({ request, phase: 'parked' });
    });
    try {
      const [first, ...args] = input;
      const action = {
        ...first, ...(first?.at ? { clock: () => +first.at } : {}),
      };
      const result = await methods[op](action, ...(op === 'quest' || op === 'debit'
        ? [ready, park === 'before'] : args));
      if (park === 'after') await ready();
      process.send({ request, result });
    } catch (error) {
      process.send({ request, error: typeof error.code === 'string' ? error.code : error.name });
    } finally {
      gates.delete(request);
    }
  });
  process.on('disconnect', () => void mongoose.disconnect().finally(() => process.exit()));
  process.send({ phase: 'ready' });
}
main().catch(() => { process.exitCode = 1; process.disconnect(); });
