'use strict';

const mongoose = require('mongoose');
const { Schema } = mongoose;

const bossSchema = new Schema({
  _id: String, period: { type: String, enum: ['daily', 'weekly'], required: true },
  startsAt: Date, endsAt: Date, rulesApproved: { type: Boolean, default: false },
  team: [String], level: Number, initialHp: Number, remainingHp: Number,
  population: Number, settled: Boolean,
}, { collection: 'boss_events', versionKey: false });
bossSchema.index({ period: 1, startsAt: 1 });

const contributionSchema = new Schema({
  _id: String, event: String, owner: String, damage: Number, at: Date,
}, { collection: 'boss_contributions', versionKey: false });
contributionSchema.index({ event: 1, owner: 1 });

const bossPlayer = new Schema({
  _id: String, event: String, owner: String, snapshot: Schema.Types.Mixed, boss: Schema.Types.Mixed,
  attempts: Number, days: [String], contribution: Number, cleared: Boolean, qualified: Boolean, settled: Boolean,
}, { collection: 'zoo_boss_players', versionKey: false });
bossPlayer.index({ event: 1, qualified: 1, settled: 1 });
bossPlayer.index({ event: 1, contribution: -1, owner: 1 });

const tournamentSchema = new Schema({
  _id: String, status: String, capacity: Number, startsAt: Date, endsAt: Date,
  registrations: [Schema.Types.Mixed], rounds: [Schema.Types.Mixed], champion: String,
  opensAt: Date, closesAt: Date, seed: String, finalRecord: String, search: Schema.Types.Mixed,
  rewards: [Schema.Types.Mixed], imageClaimed: Boolean, sequence: Number, reservationsReleased: Boolean,
}, { collection: 'tournaments', versionKey: false });
tournamentSchema.index({ status: 1, startsAt: 1 });

const registration = new Schema({
  _id: String, event: String, owner: String, order: Number, released: Boolean, eligibleAtClose: Boolean, entries: [String], team: Schema.Types.Mixed,
}, { collection: 'zoo_tournament_registrations', versionKey: false });
registration.index({ event: 1, order: 1 }, { unique: true });
registration.index({ event: 1, eligibleAtClose: 1, order: 1 });

module.exports = {
  BossEvent: mongoose.model('ZooBossEvent', bossSchema),
  BossPlayer: mongoose.model('ZooBossPlayer', bossPlayer),
  BossContribution: mongoose.model('ZooBossContribution', contributionSchema),
  TournamentEntry: mongoose.model('ZooTournamentEntry', registration),
  ZooTournament: mongoose.model('ZooTournament', tournamentSchema),
};
