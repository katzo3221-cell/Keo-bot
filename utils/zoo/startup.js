'use strict';

const { traceStartup } = require('../startupTrace');
const Operation = require('../../models/ZooOperation');
const Offer = require('../../models/ZooOffer');
const { UniqueSeason, UniqueInstance, UniqueHistory, UniqueEvent, UniqueEventPlayer } = require('../../models/ZooUnique');
const { BattleRecord, BattleReplay, BattleChallenge } = require('../../models/ZooBattle');
const { RankedProfile, RankedQueue } = require('../../models/ZooRanked');
const { BossEvent, BossContribution, BossPlayer, ZooTournament, TournamentEntry } = require('../../models/ZooEvents');
const { finalEnabled } = require('./finalRules');
const ranked = require('./ranked');
const { recoverExpired } = require('./trading');

function initZoo() {
  return Promise.all([Operation, Offer, UniqueSeason, UniqueInstance, UniqueHistory, UniqueEvent, UniqueEventPlayer, BattleRecord, BattleReplay, BattleChallenge, RankedProfile, RankedQueue, BossEvent, BossContribution, BossPlayer, ZooTournament, TournamentEntry]
    .map(model => traceStartup(`zoo.model.${model.modelName}`, () => model.init())));
}

function startRecovery() {
  let running = false;
  let lastError = 0;
  const recover = async () => {
    if (running) return;
    running = true;
    try {
      const report = await recoverExpired();
      if (report.failed && Date.now() - lastError >= 60000) {
        lastError = Date.now();
        console.warn('[Zoo] Escrows awaiting recovery', { failed: report.failed });
      }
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

function startRankedWorker() {
  let policy;
  try { policy = ranked.approvedPolicy(); }
  catch (error) {
    console.error('[Zoo] Ranked disabled', { code: error.code });
    return null;
  }
  if (!policy) return null;
  let running = false;
  let lastError = 0;
  return setInterval(async () => {
    if (running || Date.now() < policy.seasonStart) return;
    running = true;
    try { await ranked.processQueue(policy); }
    catch (error) {
      if (Date.now() - lastError >= 60000) {
        lastError = Date.now();
        console.error('[Zoo] Ranked queue processing failed', { error: error.name });
      }
    } finally { running = false; }
  }, 3000).unref();
}

function startFinalWorkers() {
  if (!finalEnabled()) return null;
  const jobs = [require('./boss').processBoss, require('./tournament').processTournament, require('./uniqueActivities').processUnique];
  let running = false;
  const logged = new Map();
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      for (const job of jobs) {
        try { await job(); }
        catch (error) {
          if (error.code !== 'zoo-writes-paused' && Date.now() - (logged.get(job) ?? 0) >= 60000) {
            logged.set(job, Date.now());
            console.error('[Zoo] Scheduled work pending', { job: job.name, code: error.code ?? error.name });
          }
        }
      }
    } finally { running = false; }
  };
  void tick();
  return setInterval(tick, 3000).unref();
}

module.exports = { initZoo, startRecovery, startRankedWorker, startFinalWorkers };
