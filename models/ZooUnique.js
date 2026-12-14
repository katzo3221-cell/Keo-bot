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

const historySchema = new Schema({
  instanceId: { type: String, index: true }, from: String, to: String, at: Date, operation: String,
}, { minimize: false, collection: 'unique_ownership_history', versionKey: false });
historySchema.index({ instanceId: 1, operation: 1 }, { unique: true });

module.exports = {
  UniqueSeason: mongoose.model('ZooUniqueSeason', seasonSchema),
  UniqueInstance: mongoose.model('ZooUniqueInstance', instanceSchema),
  UniqueHistory: mongoose.model('ZooUniqueHistory', historySchema),
};
