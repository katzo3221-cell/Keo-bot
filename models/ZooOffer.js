'use strict';

const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  _id: String,
  kind: { type: String, enum: ['trade', 'market', 'auction'], required: true },
  seller: { type: String, required: true },
  buyer: String,
  status: { type: String, required: true },
  expiresAt: { type: Date, required: true },
  recovery: { attempts: Number, nextAt: Date, failedAt: Date, code: String },
  terms: { type: mongoose.Schema.Types.Mixed, required: true },
}, { versionKey: false, minimize: false, collection: 'animal_escrows' });

schema.index({ kind: 1, seller: 1, status: 1 });
schema.index({ status: 1, expiresAt: 1, 'recovery.nextAt': 1 });
module.exports = mongoose.model('ZooOffer', schema);
