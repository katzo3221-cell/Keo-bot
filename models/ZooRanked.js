'use strict';

const mongoose = require('mongoose');

const ladderSchema = new mongoose.Schema({
  _id: String, season: Number, rating: Number, wins: Number, losses: Number, draws: Number, history: [mongoose.Schema.Types.Mixed],
}, { versionKey: false, collection: 'ranked_profiles' });

const queueSchema = new mongoose.Schema({
  _id: String, joinedAt: Date, expiresAt: Date, season: Number, elo: Number, cpr: Number, team: mongoose.Schema.Types.Mixed,
}, { versionKey: false, collection: 'ranked_queue' });
queueSchema.index({ season: 1, expiresAt: 1, joinedAt: 1 });

module.exports = {
  RankedProfile: mongoose.model('ZooRankedProfile', ladderSchema),
  RankedQueue: mongoose.model('ZooRankedQueue', queueSchema),
};
