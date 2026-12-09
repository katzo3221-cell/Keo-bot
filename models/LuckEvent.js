const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  actorId: {type:String,required:true},
  targetId: {type:String,required:true},
  delta: {type:Number,enum:[-1,1],required:true},
  expiresAt: {type:Date,required:true},
});
schema.index({expiresAt:1},{expireAfterSeconds:0});
schema.index({targetId:1,expiresAt:1});
module.exports = mongoose.model('LuckEvent',schema);
