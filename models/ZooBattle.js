'use strict';

const mongoose = require('mongoose');
const { Schema } = mongoose;
const battleSchema = new Schema({
  _id: String, players: { type: [String], index: true }, mode: String,
  at: Date, version: Number, seed: String, inputs: Schema.Types.Mixed, outcome: Schema.Types.Mixed,
}, { collection: 'battle_records', versionKey: false });
battleSchema.index({ players: 1, at: -1 });
battleSchema.index({ at: 1, mode: 1 });

const replaySchema = new Schema({
  _id: String, events: [Schema.Types.Mixed], expiresAt: { type: Date, expires: 0 },
}, { collection: 'battle_replays', versionKey: false });

const challengeSchema = new Schema({
  _id: String, from: String, to: String, expiresAt: Date, acceptedAt: Date,
}, { collection: 'zoo_battle_challenges', versionKey: false });

module.exports = {
  BattleRecord: mongoose.model('ZooBattleRecord', battleSchema),
  BattleReplay: mongoose.model('ZooBattleReplay', replaySchema),
  BattleChallenge: mongoose.model('ZooBattleChallenge', challengeSchema),
};
