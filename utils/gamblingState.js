const { L } = require('./i18n');

const MAX_BET = 250000;
const MAX_BET_OVERRIDE = 5000000;

function getMaxBet(user) {
  // No gameplay wager ceiling for explicitly privileged accounts.
  if (user?.unlimitedBet === true) return Number.MAX_SAFE_INTEGER;
  const value = user?.maxBetOverride;
  return Number.isSafeInteger(value) && value >= MAX_BET && value <= MAX_BET_OVERRIDE ? value : MAX_BET;
}
const LOCK_TTL_MS = 5 * 60 * 1000;

const processingUsers = new Set();
const lockStore = new Map();

// ==========================================
// GAMBLING LOCK SYSTEM
// ==========================================

const activeGambling = {
  has(userId) {
    const lock = lockStore.get(userId);

    if (!lock) return false;

    if (Date.now() >= lock.expiresAt) {
      lockStore.delete(userId);
      return false;
    }

    return true;
  },

  add(userId, ttlMs = LOCK_TTL_MS) {
    if (!this.has(userId)) {
      lockStore.set(userId, {
        expiresAt: Date.now() + ttlMs,
        token: null,
      });
    }

    return this;
  },

  delete(userId) {
    const lock = lockStore.get(userId);

    if (!lock || lock.token !== null) {
      return false;
    }

    return lockStore.delete(userId);
  },

  acquire(userId) {
    if (this.has(userId)) return null;

    const token = Symbol(userId);

    lockStore.set(userId, {
      expiresAt: Infinity,
      token,
    });

    return token;
  },

  release(userId, token) {
    if (
      !token ||
      lockStore.get(userId)?.token !== token
    ) {
      return false;
    }

    return lockStore.delete(userId);
  },

  clear() {
    lockStore.clear();
  },
};

// ==========================================
// SLEEP
// ==========================================

const sleep = ms =>
  new Promise(resolve =>
    setTimeout(resolve, ms)
  );

// ==========================================
// PARSE BET
// ==========================================

function parseBet(rawArg, balance, maxBet = MAX_BET) {
  if (!rawArg) return NaN;

  const cleaned = String(rawArg)
    .replace(/,/g, '')
    .trim()
    .toLowerCase();

  if (cleaned === 'all') {
    return Math.min(
      Math.floor(balance),
      maxBet
    );
  }

  if (!/^\d+$/.test(cleaned)) {
    return NaN;
  }

  return Number(cleaned);
}

// ==========================================
// VALIDATE BET
// ==========================================

function validateBet(
  rawArg,
  balance,
  usageExample,
  user = null,
  maxPayoutFactor = 100
) {
  const invalid = () => ({
    bet: null,
    error: L(
      user,
      `❌ လောင်းကြေးပမာဏ မှန်ကန်စွာ ထည့်ပါ။ (${usageExample})`,
      `❌ Please enter a valid bet amount. (${usageExample})`
    ),
  });

  const insufficient = () => ({
    bet: null,
    error: L(
      user,
      '❌ လက်ကျန်ငွေ မလုံလောက်ပါ!',
      '❌ Insufficient balance!'
    ),
  });

  if (!rawArg) return invalid();

  const cleaned = String(rawArg)
    .replace(/,/g, '')
    .trim()
    .toLowerCase();

  if (
    cleaned === 'all' &&
    balance <= 0
  ) {
    return insufficient();
  }

  const policyMax = getMaxBet(user);
  // Keep arithmetic and potential balances within the exact integer range.
  // Default factor also protects integer-scaled settlement math in arcade games.
  const factor = Math.max(2, Math.ceil(maxPayoutFactor));
  const safeMax = Math.max(0, Math.min(
    Math.floor(Number.MAX_SAFE_INTEGER / factor),
    Math.floor((Number.MAX_SAFE_INTEGER - balance) / (factor - 1))
  ));
  const maxBet = user?.unlimitedBet === true ? Math.min(policyMax, safeMax) : policyMax;
  const bet = parseBet(
    rawArg,
    balance,
    maxBet
  );

  if (
    !Number.isSafeInteger(bet) ||
    bet <= 0 ||
    !Number.isSafeInteger(balance)
  ) {
    return invalid();
  }

  if (bet > maxBet) {
    return {
      bet: null,
      error: L(
        user,
        user?.unlimitedBet === true ? `❌ ကိန်းပြည့်တွက်ချက်မှု ဘေးကင်းရန် ဤပွဲ၏ လောင်းကြေး **${maxBet.toLocaleString()} coins** ထက် မကျော်ရပါ။` : `❌ တစ်ပွဲလျှင် အများဆုံး **${maxBet.toLocaleString()} coins** အထိသာ လောင်းနိုင်ပါတယ်!`,
        user?.unlimitedBet === true ? `❌ This round exceeds the safe integer payout limit of **${maxBet.toLocaleString()} coins**.` : `❌ Maximum bet per game is **${maxBet.toLocaleString()} coins**!`
      ),
    };
  }

  if (bet > balance) {
    return insufficient();
  }

  return {
    bet,
    error: null,
  };
}

// ==========================================
// OPPONENT
// ==========================================

function extractBetAndOpponent(
  message,
  args
) {
  const opponent =
    message.mentions.users.first() ||
    null;

  const betArg =
    args.find(a => !a.startsWith('<@')) ||
    null;

  return {
    opponent,
    betArg,
  };
}

// ==========================================
// CARD DECK
// ==========================================

function createShuffledDeck() {
  const suits = [
    '♠️',
    '♥️',
    '♦️',
    '♣️',
  ];

  const ranks = [
    'A', '2', '3', '4', '5',
    '6', '7', '8', '9', '10',
    'J', 'Q', 'K',
  ];

  const deck = [];

  for (const suit of suits) {
    for (const rank of ranks) {
      deck.push({
        rank,
        suit,
      });
    }
  }

  for (
    let i = deck.length - 1;
    i > 0;
    i--
  ) {
    const j = Math.floor(
      Math.random() * (i + 1)
    );

    [deck[i], deck[j]] =
      [deck[j], deck[i]];
  }

  return deck;
}

function formatHand(
  hand,
  hideRest = false
) {
  return hand
    .map((card, idx) =>
      hideRest && idx > 0
        ? '`[ ❓ ]`'
        : `\`[ ${card.rank}${card.suit} ]\``
    )
    .join(' ');
}

// ==========================================
// EXPORTS
// ==========================================

module.exports = {
  MAX_BET,
  getMaxBet,
  activeGambling,
  processingUsers,
  sleep,
  parseBet,
  validateBet,
  extractBetAndOpponent,
  createShuffledDeck,
  formatHand,
};