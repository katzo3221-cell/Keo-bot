'use strict';

const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  _id: { type: String, required: true },
  actor: { type: String, required: true },
  kind: { type: String, required: true },
  at: { type: Date, required: true },
  result: { type: mongoose.Schema.Types.Mixed, required: true },
  mintedCoins: { type: Number, default: 0 },
  burnedCoins: { type: Number, default: 0 },
  volume: { type: Number, default: 0 },
}, { versionKey: false, minimize: false, collection: 'animal_transactions' });

schema.index({ actor: 1, kind: 1, at: -1 });
schema.index({ at: 1 });
module.exports = mongoose.model('ZooOperation', schema);
