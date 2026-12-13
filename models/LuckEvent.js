const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  actorId: {type:String,required:true},
  targetId: {type:String,required:true},
  delta: {type:Number,enum:[-1,1],required:true},
  // Legacy timestamps are retained as historical data, not used for expiry.
  expiresAt: {type:Date},
});
schema.index({targetId:1});
// MongoDB does not remove an existing TTL index when the Mongoose schema changes.
schema.statics.removeLegacyExpiryIndex = async function () {
  const indexes = await this.collection.indexes();
  for (const index of indexes) {
    if (index.expireAfterSeconds !== undefined && Object.keys(index.key || {}).length === 1 && index.key.expiresAt === 1) {
      try { await this.collection.dropIndex(index.name); }
      catch (err) { if (err.code !== 27) throw err; }
    }
  }
};
module.exports = mongoose.model('LuckEvent',schema);
