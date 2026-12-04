const mongoose = require('mongoose');

const profileSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, unique: true, index: true },
    username: { type: String, default: '' },
    title: { type: String, default: '', maxlength: 60 },
    bio: { type: String, default: 'No bio set yet.', maxlength: 240 },
    bannerUrl: { type: String, default: '' },
    color: { type: String, default: '#7C5CFF' },
    ringId: { type: String, default: '' },
    ringCode: { type: String, default: '' },
    ringName: { type: String, default: '' },
    partnerName: { type: String, default: '' },
    partnerId: { type: String, default: '' },
    badges: { type: [String], default: [] },
    teamPreview: { type: [String], default: [] },
    stats: {
      gamesPlayed: { type: Number, default: 0 },
      gamesWon: { type: Number, default: 0 },
      totalWagered: { type: Number, default: 0 },
      biggestWin: { type: Number, default: 0 },
      drops: { type: Number, default: 0 },
      wishes: { type: Number, default: 0 },
    },
  },
  { timestamps: true }
);

async function getOrCreateProfile(userId, username = '') {
  const existing = await Profile.findOne({ userId });
  if (existing) {
    if (username && existing.username !== username) {
      existing.username = username;
      await existing.save();
    }
    return existing;
  }
  return Profile.create({ userId, username });
}

const Profile = mongoose.models.Profile || mongoose.model('Profile', profileSchema);

module.exports = { Profile, getOrCreateProfile };