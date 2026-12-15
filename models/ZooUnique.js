'use strict';

const mongoose = require('mongoose');
const { Schema } = mongoose;

const seasonSchema = new Schema({
  _id: Number, startsAt: Date, endsAt: Date, counts: { type: Schema.Types.Mixed, default: {} },
}, { minimize: false, collection: 'unique_allocations' });

const instanceSchema = new Schema({
  _id: String, speciesId: { type: String, required: true }, season: Number, serial: Number,
  owner: { type: String, required: true, index: true }, originalOwner: String, method: String, mintedAt: Date,
  escrow: { type: String, default: null },
}, { minimize: false, collection: 'unique_instances' });

instanceSchema.index({ speciesId: 1, serial: 1 }, { unique: true });
instanceSchema.index({ season: 1, originalOwner: 1 }, {
  unique: true, partialFilterExpression: { method: 'shard' },
});
instanceSchema.index({ season: 1, originalOwner: 1, method: 1 }, {
  unique: true, partialFilterExpression: { method: { $in: ['event', 'achievement', 'tournament'] } },
});

const event = new Schema({
  _id: String, season: Number, ordinal: Number, startsAt: Date, endsAt: Date,
  seed: String, status: String, winners: [Schema.Types.Mixed], available: Number,
}, { collection: 'zoo_unique_events', versionKey: false });
event.index({ season: 1, ordinal: 1 }, { unique: true });

const participant = new Schema({
  _id: String, event: String, owner: String, points: Number, days: Schema.Types.Mixed, activeDays: Number,
}, { collection: 'zoo_unique_event_players', versionKey: false });
participant.index({ event: 1, points: 1, activeDays: 1, owner: 1 });


const historySchema = new Schema({
  instanceId: { type: String, index: true }, from: String, to: String, at: Date, operation: String,
}, { minimize: false, collection: 'unique_ownership_history', versionKey: false });
historySchema.index({ instanceId: 1, operation: 1 }, { unique: true });

module.exports = {
  UniqueEvent: mongoose.model('ZooUniqueEvent', event),
  UniqueEventPlayer: mongoose.model('ZooUniqueEventPlayer', participant),
  UniqueSeason: mongoose.model('ZooUniqueSeason', seasonSchema),
  UniqueInstance: mongoose.model('ZooUniqueInstance', instanceSchema),
  UniqueHistory: mongoose.model('ZooUniqueHistory', historySchema),
};
