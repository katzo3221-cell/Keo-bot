'use strict';

const mongoose = require('mongoose');
const { Schema } = mongoose;

const bossSchema = new Schema({
  _id: String, period: { type: String, enum: ['daily', 'weekly'], required: true },
  startsAt: Date, endsAt: Date, rulesApproved: { type: Boolean, default: false },
  team: [String], level: Number, initialHp: Number, remainingHp: Number,
}, { collection: 'boss_events', versionKey: false });
bossSchema.index({ period: 1, startsAt: 1 });

const contributionSchema = new Schema({
  _id: String, event: String, owner: String, damage: Number, at: Date,
}, { collection: 'boss_contributions', versionKey: false });
contributionSchema.index({ event: 1, owner: 1 });

const tournamentSchema = new Schema({
  _id: String, status: String, capacity: Number, startsAt: Date, endsAt: Date,
  registrations: [Schema.Types.Mixed], rounds: [Schema.Types.Mixed], champion: String,
}, { collection: 'tournaments', versionKey: false });
tournamentSchema.index({ status: 1, startsAt: 1 });

module.exports = {
  BossEvent: mongoose.model('ZooBossEvent', bossSchema),
  BossContribution: mongoose.model('ZooBossContribution', contributionSchema),
  ZooTournament: mongoose.model('ZooTournament', tournamentSchema),
};
