const mongoose = require('mongoose');
const { enabled: zooV2Enabled, newState: newZooState } = require('../utils/zoo/migration');

const {
  getTodayMyanmarDate,
} = require('../utils/helpers');

const {
  L,
  setLangCache,
} = require('../utils/i18n');

const DAILY_PROFILE_EXP_LIMIT = 3000;
const DAILY_BATTLE_CRATE_LIMIT = 5;

// ======================================
// MINES ROUND SCHEMA
// ======================================

const minesRoundSchema =
  new mongoose.Schema(
    {
      id: {
        type: String,
        required: true,
      },

      payout: {
        type: Number,
        required: true,
        min: 0,
      },
    },
    {
      _id: false,
    }
  );

// ======================================
// DAILY QUESTS
// ======================================

const DAILY_QUESTS_LIST = [
  {
    id: 'hunt',
    title: '🏹 အမဲ ၁၀ ကြိမ်လိုက်ပါ (Khunt)',
    titleEn: '🏹 Hunt 10 times (Khunt)',
    target: 10,
    rewardCoins: 1500,
    rewardCrates: 1,
    rewardExp: 50,
  },
  {
    id: 'battleWin',
    title: '⚔️ တိုက်ပွဲ ၃ ပွဲ အနိုင်ရအောင်တိုက်ပါ (Kbattle)',
    titleEn: '⚔️ Win 3 battles (Kbattle)',
    target: 3,
    rewardCoins: 2000,
    rewardCrates: 1,
    rewardExp: 60,
  },
  {
    id: 'work',
    title: '💼 အလုပ် ၂ ကြိမ်လုပ်ပါ (Kwork)',
    titleEn: '💼 Work 2 times (Kwork)',
    target: 2,
    rewardCoins: 1000,
    rewardCrates: 0,
    rewardExp: 50,
  },
];

// ======================================
// USER SCHEMA
// ======================================

const userSchema = new mongoose.Schema({
  userId: {
    type: String,
    required: true,
    unique: true,
  },

  username: {
    type: String,
    default: 'Unknown',
  },

  lang: {
    type: String,
    default: 'mm',
  },

  balance: {
    type: Number,
    default: 200,
  },

  // Optional unlimited virtual-coin wagers; exact-integer protections still apply.
  unlimitedBet: { type: Boolean, default: false },

  // Optional per-player virtual-coin wager limit, managed by the bot owner.
  maxBetOverride: {
    type: Number,
    default: null,
    min: 250000,
    max: 5000000,
    validate: { validator: value => value == null || Number.isSafeInteger(value) },
  },

  // New accounts are explicitly marked in getUser; legacy accounts keep their balance.
  rulesAcceptedVersion: { type: Number, default: 0 },
  rulesAcceptedAt: { type: Date, default: null },
  starterGrantPending: { type: Boolean, default: false },
  starterGrantClaimedAt: { type: Date, default: null },

  // ======================================
  // MINES RECOVERY SYSTEM
  // ======================================

  minesRound: {
    type: minesRoundSchema,
    default: null,
  },

  lastMinesSettlement: {
    type: minesRoundSchema,
    default: null,
  },

  // ======================================
  // ECONOMY
  // ======================================

  lastDaily: {
    type: Number,
    default: 0,
  },

  dailyStreak: {
    type: Number,
    default: 0,
  },

  lastLuckActionAt: { type: Number, default: 0 },
  curseEnabled: { type: Boolean, default: true },
  luckRevision: { type: Number, default: 0 },

  lastWork: {
    type: Number,
    default: 0,
  },

  // ======================================
  // ZOO SYSTEM
  // ======================================

  zooV2: { type: mongoose.Schema.Types.Mixed, default: undefined },

  zoo: {
    type: Object,
    default: {},
  },

  zooValue: {
    type: Number,
    default: 0,
  },

  zooCount: {
    type: Number,
    default: 0,
  },

  battleTeam: {
    type: [String],
    default: [],
  },

  // ======================================
  // MARRIAGE & RINGS
  // ======================================

  rings: {
    type: Object,
    default: {},
  },

  marriedTo: {
    type: String,
    default: null,
  },

  marriedToName: {
    type: String,
    default: null,
  },

  marriedRing: {
    type: String,
    default: null,
  },

  marriedAt: {
    type: Date,
    default: null,
  },

  // Reversible per-player protection against accidental divorce.
  divorceLocked: {
    type: Boolean,
    default: false,
  },

  // ======================================
  // ANIMAL COLLECTION
  // ======================================

  collectedAnimals: {
    type: [String],
    default: [],
  },

  collectedCount: {
    type: Number,
    default: 0,
  },

  // ======================================
  // ITEMS & INVENTORY
  // ======================================

  items: {
    type: [String],
    default: [],
  },

  itemUses: {
    type: Object,
    default: {},
  },

  storedItems: {
    type: Object,
    default: {},
  },

  dailyHuntItemCount: {
    type: Number,
    default: 0,
  },

  dailyHuntItemDate: {
    type: String,
    default: '',
  },

  huntCount: {
    type: Number,
    default: 0,
  },

  amvLocked: {
    type: Boolean,
    default: false,
  },

  actions: {
    type: Object,
    default: {},
  },

  boxes: {
    type: Number,
    default: 0,
  },

  // ======================================
  // PROFILE LEVEL & EXP
  // ======================================

  exp: {
    type: Number,
    default: 0,
  },

  level: {
    type: Number,
    default: 1,
  },

  dailyProfileExpCount: {
    type: Number,
    default: 0,
  },

  dailyProfileExpDate: {
    type: String,
    default: '',
  },

  // ======================================
  // BATTLE LEVEL & EXP
  // ======================================

  battleExp: {
    type: Number,
    default: 0,
  },

  battleLevel: {
    type: Number,
    default: 1,
  },

  dailyBattleCrateCount: {
    type: Number,
    default: 0,
  },

  dailyBattleCrateDate: {
    type: String,
    default: '',
  },

  // ======================================
  // ADMIN SYSTEM
  // ======================================

  isBanned: {
    type: Boolean,
    default: false,
  },

  isHiddenTop: {
    type: Boolean,
    default: false,
  },

  // ======================================
  // DAILY QUEST SYSTEM
  // ======================================

  dailyQuestDate: {
    type: String,
    default: '',
  },

  dailyQuests: {
    type: Object,

    default: () => ({
      hunt: 0,
      battleWin: 0,
      work: 0,
      claimed: [],
    }),
  },
});

// ======================================
// DATABASE INDEXES
// ======================================

userSchema.index({
  isBanned: 1,
  balance: -1,
});

userSchema.index({
  isBanned: 1,
  level: -1,
  exp: -1,
});

userSchema.index({
  isBanned: 1,
  battleLevel: -1,
  battleExp: -1,
});

userSchema.index({
  isBanned: 1,
  zooValue: -1,
  zooCount: -1,
});

userSchema.index({
  isBanned: 1,
  collectedCount: -1,
});

// Existing commands that save a hydrated player outside a session must not
// overwrite economic fields changed by another bot process.
const guardedZooPaths = [
  'balance', 'boxes', 'level', 'exp', 'dailyProfileExpDate', 'dailyProfileExpCount',
  'dailyQuestDate', 'dailyQuests', 'battleLevel', 'battleExp', 'lastDaily', 'dailyStreak',
];

function rememberEconomy(doc) {
  doc.$locals.zooEconomy = guardedZooPaths.map(path => {
    const value = doc.get(path);
    return { path, value: value && typeof value === 'object' ? structuredClone(value) : value,
      defaulted: doc.$isDefault(path) };
  });
}

userSchema.post('init', rememberEconomy);

userSchema.pre('save', function protectZooEconomy() {
  if (!zooV2Enabled() || this.zooV2?.version !== 2 || this.isNew || this.$session()) return;
  const paths = this.$locals.zooEconomy?.filter(({ path }) => this.isModified(path)) ?? [];
  if (!paths.length) return;

  const prior = this.$locals.zooOriginalWhere ?? this.$where ?? {};
  this.$locals.zooOriginalWhere = prior;
  const conditions = paths.map(({ path, value, defaulted }) => {
    if (value === undefined) return { [path]: { $exists: false } };
    const same = { [path]: value };
    return defaulted ? { $or: [same, { [path]: { $exists: false } }] } : same;
  });
  this.$where = { ...prior, $and: [...(prior.$and ?? []), ...conditions] };
});

userSchema.post('save', function rememberSavedEconomy(doc) {
  rememberEconomy(doc);
  if (doc.$locals.zooOriginalWhere) {
    doc.$where = doc.$locals.zooOriginalWhere;
    delete doc.$locals.zooOriginalWhere;
  }
});

const User = mongoose.model(
  'User',
  userSchema
);

// ======================================
// GET USER
// ======================================

const authorizationFields = Object.freeze({ userId: 1, username: 1, lang: 1, rulesAcceptedVersion: 1,
  isBanned: 1, amvLocked: 1, 'zooV2.version': 1 });

async function getUser(
  userId,
  username = 'Unknown',
  { authorizationOnly = false, commandRead, projection = authorizationOnly ? authorizationFields : undefined } = {}
) {
  const findUser = () => {
    const query = User.findOne({ userId });
    return projection ? query.select(projection).lean() : query;
  };
  let user = commandRead === undefined ? await findUser() :
    commandRead.player && (projection ? commandRead.player : User.hydrate(commandRead.player));

  if (!user) {
    user = new User({
      userId,
      username,
      balance: 0,
      starterGrantPending: true,
      ...(zooV2Enabled() ? { zooV2: newZooState(true), lang: 'en' } : {}),
    });

    try {
      await user.save();
    } catch (err) {
      // A simultaneous mention / command can create the same account.
      if (err?.code !== 11000) throw err;
      user = await findUser();
      if (!user) throw err;
    }

  } else if (
    username !== 'Unknown' &&
    user.username !== username
  ) {
    user.username = username;
  }

  setLangCache(
    user.userId,
    user.lang
  );

  return user;
}

// ======================================
// ENSURE DAILY QUESTS
// ======================================

function ensureDailyQuests(user, at) {
  const todayStr =
    getTodayMyanmarDate(at);

  if (
    user.dailyQuestDate !== todayStr ||
    !user.dailyQuests
  ) {
    user.dailyQuestDate = todayStr;

    user.dailyQuests = {
      hunt: 0,
      battleWin: 0,
      work: 0,
      claimed: [],
    };

    user.markModified('dailyQuests');

  } else if (
    !Array.isArray(
      user.dailyQuests.claimed
    )
  ) {
    user.dailyQuests.claimed = [];

    user.markModified('dailyQuests');
  }
}

// ======================================
// UPDATE QUEST PROGRESS
// ======================================

function updateQuestProgress(
  user,
  questId,
  amount = 1,
  at
) {
  ensureDailyQuests(user, at);

  user.dailyQuests[questId] =
    (user.dailyQuests[questId] || 0) +
    amount;

  user.markModified('dailyQuests');
}

// ======================================
// PROFILE LEVEL REWARDS
// ======================================

function getProfileLevelReward(level) {
  let coins = 10000;

  if (level <= 2) {
    coins = 10000;

  } else if (level === 3) {
    coins = 12500;

  } else if (level === 4) {
    coins = 15000;

  } else if (level === 5) {
    coins = 17500;

  } else if (level === 6) {
    coins = 20000;

  } else if (level === 7) {
    coins = 25000;

  } else if (level === 8) {
    coins = 30000;

  } else if (level === 9) {
    coins = 35000;

  } else if (level === 10) {
    coins = 40000;

  } else {
    coins =
      40000 + (level - 10) * 5000;
  }

  const crates =
    level % 5 === 0 ? 2 : 1;

  return {
    coins,
    crates,
  };
}

// ======================================
// ADD PROFILE EXP
// ======================================

function addProfileExp(
  user,
  amount,
  at
) {
  const todayStr =
    getTodayMyanmarDate(at);

  if (
    user.dailyProfileExpDate !== todayStr
  ) {
    user.dailyProfileExpDate =
      todayStr;

    user.dailyProfileExpCount = 0;
  }

  const remainingDaily = Math.max(
    0,
    DAILY_PROFILE_EXP_LIMIT -
      (user.dailyProfileExpCount || 0)
  );

  const actualAdded = Math.min(
    amount,
    remainingDaily
  );

  const hitDailyLimit =
    actualAdded <= 0;

  if (actualAdded > 0) {
    user.exp =
      (user.exp || 0) +
      actualAdded;

    user.dailyProfileExpCount =
      (user.dailyProfileExpCount || 0) +
      actualAdded;
  }

  let leveledUp = false;

  let totalRewardCoins = 0;
  let totalRewardCrates = 0;

  let neededExp =
    (user.level || 1) * 150;

  while (user.exp >= neededExp) {
    user.exp -= neededExp;

    user.level =
      (user.level || 1) + 1;

    leveledUp = true;

    const reward =
      getProfileLevelReward(
        user.level
      );

    totalRewardCoins +=
      reward.coins;

    totalRewardCrates +=
      reward.crates;

    neededExp =
      user.level * 150;
  }

  let levelUpText = '';

  if (leveledUp) {
    user.balance =
      (user.balance || 0) +
      totalRewardCoins;

    user.boxes =
      (user.boxes || 0) +
      totalRewardCrates;

    levelUpText = L(
      user,

      `\n🎊 **PROFILE LEVEL UP!** သင်သည် **Profile Level ${user.level}** သို့ ရောက်ရှိသွားပါပြီ!\n` +
      `🎁 Level ဆုလက်ဆောင်: **+${totalRewardCoins.toLocaleString()} coins** နှင့် \`000\` 🎁 **+${totalRewardCrates} လုံး** ရရှိပါတယ်!`,

      `\n🎊 **PROFILE LEVEL UP!** You reached **Profile Level ${user.level}**!\n` +
      `🎁 Level Reward: **+${totalRewardCoins.toLocaleString()} coins** and \`000\` 🎁 **+${totalRewardCrates}**!`
    );
  }

  return {
    addedExp: actualAdded,
    hitDailyLimit,

    dailyTotal:
      user.dailyProfileExpCount,

    leveledUp,
    levelUpText,
  };
}

// ======================================
// BATTLE LEVEL REWARD
// ======================================

function getBattleLevelReward(level) {
  const coins = Math.min(
    level * 1000,
    50000
  );

  const crates =
    level % 5 === 0 ? 1 : 0;

  return {
    coins,
    crates,
  };
}

// ======================================
// ADD BATTLE EXP AND REWARD
// ======================================

function addBattleExpReward(
  user,
  amount
) {
  user.battleExp =
    (user.battleExp || 0) +
    amount;

  let leveledUp = false;

  let totalRewardCoins = 0;
  let totalRewardCrates = 0;

  let neededExp =
    (user.battleLevel || 1) * 100;

  while (
    user.battleExp >= neededExp
  ) {
    user.battleExp -= neededExp;

    user.battleLevel =
      (user.battleLevel || 1) + 1;

    leveledUp = true;

    const reward =
      getBattleLevelReward(
        user.battleLevel
      );

    totalRewardCoins +=
      reward.coins;

    totalRewardCrates +=
      reward.crates;

    neededExp =
      user.battleLevel * 100;
  }

  let levelUpText = '';

  if (leveledUp) {
    user.balance =
      (user.balance || 0) +
      totalRewardCoins;

    user.boxes =
      (user.boxes || 0) +
      totalRewardCrates;

    const crateNoteMm =
      totalRewardCrates > 0
        ? ` နှင့် \`000\` 🎁 **+${totalRewardCrates} လုံး**`
        : '';

    const crateNoteEn =
      totalRewardCrates > 0
        ? ` & \`000\` 🎁 **+${totalRewardCrates}**`
        : '';

    levelUpText = L(
      user,

      `\n🔥 **BATTLE LEVEL UP!** **Battle Level ${user.battleLevel}** သို့ ရောက်ရှိသွားပါပြီ! (ဆု: **+${totalRewardCoins.toLocaleString()} coins**${crateNoteMm})`,

      `\n🔥 **BATTLE LEVEL UP!** You reached **Battle Level ${user.battleLevel}**! (Reward: **+${totalRewardCoins.toLocaleString()} coins**${crateNoteEn})`
    );
  }

  return {
    leveledUp,

    rewardCoins:
      totalRewardCoins,

    rewardCrates:
      totalRewardCrates,

    levelUpText,
  };
}

// ======================================
// BATTLE CRATE DROP
// ======================================

function tryDropBattleCrate(
  user,
  chance
) {
  const todayStr =
    getTodayMyanmarDate();

  if (
    user.dailyBattleCrateDate !== todayStr
  ) {
    user.dailyBattleCrateDate =
      todayStr;

    user.dailyBattleCrateCount = 0;
  }

  if (
    user.dailyBattleCrateCount >=
    DAILY_BATTLE_CRATE_LIMIT
  ) {
    return {
      dropped: false,
      limitReached: true,

      dailyCount:
        user.dailyBattleCrateCount,
    };
  }

  if (Math.random() < chance) {
    user.boxes =
      (user.boxes || 0) + 1;

    user.dailyBattleCrateCount += 1;

    return {
      dropped: true,
      limitReached: false,

      dailyCount:
        user.dailyBattleCrateCount,
    };
  }

  return {
    dropped: false,
    limitReached: false,

    dailyCount:
      user.dailyBattleCrateCount,
  };
}

// ======================================
// ADD BATTLE EXP
// ======================================

function addBattleExp(
  user,
  amount
) {
  return addBattleExpReward(
    user,
    amount
  ).leveledUp;
}

// ======================================
// MODULE EXPORTS
// ======================================

module.exports = {
  User,
  getUser,
  authorizationFields,
  addProfileExp,
  addBattleExp,
  addBattleExpReward,
  tryDropBattleCrate,
  ensureDailyQuests,
  updateQuestProgress,
  DAILY_PROFILE_EXP_LIMIT,
  DAILY_BATTLE_CRATE_LIMIT,
  DAILY_QUESTS_LIST,
};
