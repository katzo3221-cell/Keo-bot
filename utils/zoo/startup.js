'use strict';

const Operation = require('../../models/ZooOperation');
const Offer = require('../../models/ZooOffer');
const { UniqueSeason, UniqueInstance, UniqueHistory } = require('../../models/ZooUnique');
const { BattleRecord, BattleReplay, BattleChallenge } = require('../../models/ZooBattle');
const { RankedProfile, RankedQueue } = require('../../models/ZooRanked');
const { BossEvent, BossContribution, ZooTournament } = require('../../models/ZooEvents');
const { recoverExpired } = require('./trading');

function initZoo() {
  return Promise.all([Operation, Offer, UniqueSeason, UniqueInstance, UniqueHistory, BattleRecord, BattleReplay, BattleChallenge, RankedProfile, RankedQueue, BossEvent, BossContribution, ZooTournament]
    .map(model => model.init()));
}

function startRecovery() {
  let running = false;
  let lastError = 0;
  const recover = async () => {
    if (running) return;
    running = true;
    try {
      await recoverExpired();
    } catch (error) {
      if (Date.now() - lastError >= 60000) {
        lastError = Date.now();
        console.error('[Zoo] Escrow recovery failed', typeof error.code === 'number' ? error.code : error.name);
      }
    } finally {
      running = false;
    }
  };
  void recover();
  return setInterval(recover, 15000).unref();
}

module.exports = { initZoo, startRecovery };
