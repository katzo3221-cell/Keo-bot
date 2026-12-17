'use strict';

const Offer = require('../../models/ZooOffer');
const { User } = require('../../models/User');
const { byId } = require('../../data/zoo/catalog');
const { config } = require('../../data/zoo/config');
const { requireZoo, stateOf, loadPlayer, savePlayer, transact, readReceipt, receive, remove } = require('./store');
const { positiveInt, safeAdd, safeProduct, cumulativeTax } = require('./rules');
const { fenceWrite, sessionTransaction } = require('./cutover');
const { takeSerial, releaseSerial } = require('./unique');
const { isAuthorized } = require('../authorization');
const { isOwner } = require('../helpers');

const limits = config.trade;
const tradingEnabled = (env = process.env) => env.ZOO_V2_ENABLED === '1' && env.ZOO_V2_TRADING === '1';

async function admit(action, kind, execute) {
  if (!tradingEnabled()) {
    requireZoo(typeof action.id === 'string' && action.id.length > 0 && action.id.length <= 160, 'invalid-operation');
    const receipt = await readReceipt(action.id, action.actor, kind);
    requireZoo(receipt !== null, 'trading-disabled');
    return receipt;
  }
  return transact({ ...action, kind }, context => {
    // The transaction checks for a receipt first, including on driver retry.
    requireZoo(tradingEnabled(), 'trading-disabled');
    return execute(context);
  });
}
const empty = () => ({ coins: 0, animals: {}, serials: [] });

function transferAsset(input) {
  const assets = empty();
  if (input?.coins != null && input.coins !== 0) assets.coins = positiveInt(input.coins);
  const animals = Object.entries(input?.animals ?? {});
  const serials = input?.serials ?? [];
  requireZoo(animals.length <= 12 && Array.isArray(serials) && serials.length <= 10 &&
    new Set(serials).size === serials.length, 'bundle-limit');
  for (const [id, qty] of animals) {
    requireZoo(Object.hasOwn(byId, id) && byId[id].kind !== 'unique', 'invalid-species');
    assets.animals[id] = positiveInt(qty);
  }
  for (const id of serials) requireZoo(typeof id === 'string' && /^1:[a-z]+:\d{3}$/.test(id), 'invalid-serial');
  assets.serials = [...serials];
  return assets;
}

function requireUnlocked(user, at) {
  const zoo = stateOf(user);
  const created = user._id.getTimestamp();
  requireZoo(user.level >= limits.level && +at - +created >= limits.ageMs &&
    zoo.totalHunts >= limits.hunts, 'trading-locked');
}

async function hold(user, assets, offer, context) {
  requireZoo(user.balance >= assets.coins, 'insufficient-coins');
  user.balance = safeAdd(user.balance, -assets.coins);
  for (const [id, qty] of Object.entries(assets.animals)) remove(user.zooV2, id, qty, 0, context.now());
  for (const id of assets.serials) await takeSerial(user, user.zooV2, id, offer, context.session, context.now());
}

async function release(from, to, assets, offer, operation, context, tax = 0) {
  to.balance = safeAdd(to.balance, assets.coins - tax);
  for (const [id, qty] of Object.entries(assets.animals)) receive(to.zooV2, id, qty, 'trade', context.at);
  for (const serial of assets.serials) await releaseSerial(serial, from, to, offer, operation, context);
}

async function refundPlayer(id, session) {
  const user = await User.findOne({ userId: id }).session(session);
  stateOf(user);
  return user;
}

async function saveOffer(offer, context) {
  offer.markModified('terms');
  await offer.save({ session: context.session });
}

async function requireOffer(id, kind, context, allowExpired = false) {
  const offer = await Offer.findOne({ _id: id, kind, status: 'open' }).session(context.session);
  requireZoo(offer, 'offer-unavailable');
  if (!allowExpired) context.expectBefore(offer.expiresAt, 'offer-unavailable');
  return offer;
}

async function createTrade(action, buyer, bundle) {
  return admit(action, 'trade-create', async context => {
    requireZoo(buyer && buyer !== action.actor, 'invalid-counterparty');
    const assets = transferAsset(bundle);
    const actor = await loadPlayer(action.actor, context.session);
    const partner = await loadPlayer(buyer, context.session);
    requireUnlocked(actor, context.at);
    requireUnlocked(partner, context.at);
    await hold(actor, assets, action.id, context);
    const offer = new Offer({
      _id: action.id, kind: 'trade', seller: action.actor, buyer, status: 'open',
      expiresAt: new Date(+context.now() + limits.listingMs),
      terms: { seller: assets, buyer: empty(), version: 1, accepted: [], confirmed: [] },
    });
    await savePlayer(actor, context.session);
    await saveOffer(offer, context);
    return { result: { id: offer.id, revision: 1 } };
  });
}

async function tradeStep(action, id, step, revision, bundle) {
  requireZoo(['offer', 'accept', 'confirm'].includes(step), 'invalid-operation');
  return admit(action, `trade-${step}`, async context => {
    const offer = await requireOffer(id, 'trade', context);
    const terms = offer.terms;
    const seller = offer.seller === action.actor;
    requireZoo(seller || offer.buyer === action.actor, 'invalid-counterparty');
    requireZoo(positiveInt(revision) === terms.version, 'stale-offer');
    const actor = await loadPlayer(action.actor, context.session);
    requireUnlocked(actor, context.at);
    const other = await loadPlayer(seller ? offer.buyer : offer.seller, context.session);
    requireUnlocked(other, context.at);
    if (step === 'offer') {
      const side = seller ? 'seller' : 'buyer';
      await release(action.actor, actor, terms[side], id, action.id, context);
      terms[side] = transferAsset(bundle);
      await hold(actor, terms[side], id, context);
      terms.version = safeAdd(terms.version, 1);
      terms.accepted = [];
      terms.confirmed = [];
      await savePlayer(actor, context.session);
    } else if (step === 'accept') {
      if (!terms.accepted.includes(action.actor)) terms.accepted.push(action.actor);
    } else {
      requireZoo(step === 'confirm' && terms.accepted.length === 2, 'trade-not-accepted');
      if (!terms.confirmed.includes(action.actor)) terms.confirmed.push(action.actor);
    }

    let burnedCoins = 0;
    let volume = 0;
    if (terms.confirmed.length === 2) {
      const [a, b] = seller ? [actor, other] : [other, actor];
      for (const [from, to, assets] of [[a, b, terms.seller], [b, a, terms.buyer]]) {
        const tax = assets.coins ? cumulativeTax(0, assets.coins, limits.tax.direct) : 0;
        await release(from.userId, to, assets, id, action.id, context, tax);
        burnedCoins = safeAdd(burnedCoins, tax);
        volume = safeAdd(volume, assets.coins);
      }
      offer.status = 'settled';
      await savePlayer(a, context.session, context);
      await savePlayer(b, context.session, context);
    }
    await saveOffer(offer, context);
    return { result: { id, revision: terms.version, status: offer.status, accepted: terms.accepted.length,
      confirmed: terms.confirmed.length }, burnedCoins, volume };
  });
}

async function makeListing(action, kind, asset, unitPrice, hours) {
  requireZoo(['market', 'auction'].includes(kind), 'invalid-listing');
  return admit(action, `${kind}-create`, async context => {
    const isMarket = kind === 'market';
    const quantity = positiveInt(asset.quantity);
    const unit = positiveInt(unitPrice);
    safeProduct(unit, quantity);
    const serial = asset.serial;
    const animal = Object.hasOwn(byId, asset.id) && byId[asset.id];
    requireZoo(serial ? quantity === 1 : animal && animal.kind !== 'unique', 'invalid-species');
    requireZoo(isMarket || serial || animal.kind === 'legacy' || ['L', 'M', 'DV', 'CL'].includes(animal.rank), 'auction-rank');
    if (!isMarket) requireZoo(limits.auctionHours.includes(hours), 'auction-duration');
    const actor = await loadPlayer(action.actor, context.session);
    requireUnlocked(actor, context.at);
    const count = await Offer.countDocuments({ kind, seller: action.actor, status: 'open' }).session(context.session);
    requireZoo(count < (isMarket ? limits.listings : limits.auctions), 'listing-limit');
    const assets = transferAsset(serial ? { serials: [serial] } : { animals: { [asset.id]: quantity } });
    await hold(actor, assets, action.id, context);
    const offer = new Offer({ _id: action.id, kind, seller: action.actor, status: 'open',
      expiresAt: new Date(+context.now() + (isMarket ? limits.listingMs : hours * 3600000)),
      terms: { asset: serial ? { serial } : { id: asset.id }, remaining: quantity, unit, gross: 0, extension: 0 } });
    await savePlayer(actor, context.session);
    await saveOffer(offer, context);
    return { result: { id: offer.id, status: 'open' } };
  });
}

function listedAssets(offer, quantity) {
  const { asset } = offer.terms;
  return transferAsset(asset.serial ? { serials: [asset.serial] } : { animals: { [asset.id]: quantity } });
}

async function purchase(action, id, count) {
  return admit(action, 'market-purchase', async context => {
    const quantity = positiveInt(count);
    const offer = await requireOffer(id, 'market', context);
    requireZoo(offer.seller !== action.actor && quantity <= offer.terms.remaining, 'invalid-purchase');
    const buyer = await loadPlayer(action.actor, context.session);
    requireUnlocked(buyer, context.at);
    const seller = await loadPlayer(offer.seller, context.session);
    const { terms } = offer;
    const gross = safeProduct(quantity, terms.unit);
    const tax = cumulativeTax(terms.gross, gross, limits.tax.market);
    requireZoo(buyer.balance >= gross, 'insufficient-coins');
    buyer.balance = safeAdd(buyer.balance, -gross);
    seller.balance = safeAdd(seller.balance, gross - tax);
    await release(seller.userId, buyer, listedAssets(offer, quantity), id, action.id, context);
    terms.gross = safeAdd(terms.gross, gross);
    terms.remaining -= quantity;
    if (!terms.remaining) offer.status = 'settled';
    await savePlayer(buyer, context.session, context);
    await savePlayer(seller, context.session, context);
    await saveOffer(offer, context);
    return { result: { id, quantity, gross, tax, remaining: terms.remaining }, burnedCoins: tax, volume: gross };
  });
}

async function bid(action, id, amount) {
  return admit(action, 'auction-bid', async context => {
    const coins = positiveInt(amount);
    const offer = await requireOffer(id, 'auction', context);
    const { terms } = offer;
    const previous = terms.bid;
    const minimum = previous
      ? BigInt(previous.coins) + (BigInt(previous.coins) * BigInt(limits.increase) + 99n) / 100n
      : BigInt(terms.unit);
    requireZoo(offer.seller !== action.actor && BigInt(coins) >= minimum, 'invalid-bid');
    const bidder = await loadPlayer(action.actor, context.session);
    await loadPlayer(offer.seller, context.session);
    requireUnlocked(bidder, context.at);
    if (previous) {
      const old = previous.bidder === bidder.userId ? bidder : await refundPlayer(previous.bidder, context.session);
      old.balance = safeAdd(old.balance, previous.coins);
      if (old !== bidder) await savePlayer(old, context.session);
    }
    requireZoo(bidder.balance >= coins, 'insufficient-coins');
    bidder.balance = safeAdd(bidder.balance, -coins);
    terms.bid = { bidder: bidder.userId, coins };
    const extension = Math.max(0, Math.min(limits.snipingMs - (+offer.expiresAt - +context.now()),
      limits.extensionMs - terms.extension));
    offer.expiresAt = new Date(+offer.expiresAt + extension);
    terms.extension += extension;
    await savePlayer(bidder, context.session);
    await saveOffer(offer, context);
    return { result: { id, coins, expiresAt: offer.expiresAt } };
  });
}

async function close(action, kind, id, expiry = false) {
  return transact({ ...action, kind: `${kind}-${expiry ? 'expiry' : 'cancel'}` }, async context => {
    const offer = await requireOffer(id, kind, context, expiry);
    const expired = +context.now() >= +offer.expiresAt;
    const { terms } = offer;
    requireZoo(expiry ? expired : !expired && (offer.seller === action.actor || offer.buyer === action.actor),
      'offer-unavailable');
    requireZoo(expired || kind !== 'auction' || !terms.bid, 'auction-has-bid');
    const seller = await refundPlayer(offer.seller, context.session);
    const buyer = kind === 'trade' ? await refundPlayer(offer.buyer, context.session) : undefined;
    if (!expiry) {
      const caller = offer.seller === action.actor ? seller : buyer;
      requireZoo(isAuthorized(caller) && (!caller.isBanned || isOwner(action.actor)), 'account-unavailable');
    }
    let burnedCoins = 0;
    let volume = 0;
    if (kind === 'trade') {
      await release(seller.userId, seller, terms.seller, id, action.id, context);
      await release(buyer.userId, buyer, terms.buyer, id, action.id, context);
      await savePlayer(buyer, context.session, context);
    } else if (kind === 'auction' && terms.bid) {
      // A bid accepted while both parties were eligible is binding. Moderation
      // blocks new commitments but does not confiscate already-held assets.
      const buyer = await refundPlayer(terms.bid.bidder, context.session);
      volume = terms.bid.coins;
      burnedCoins = cumulativeTax(0, volume, limits.tax.auction);
      seller.balance = safeAdd(seller.balance, volume - burnedCoins);
      await release(seller.userId, buyer, listedAssets(offer, terms.remaining), id, action.id, context);
      await savePlayer(buyer, context.session, context);
    } else {
      await release(seller.userId, seller, listedAssets(offer, terms.remaining), id, action.id, context);
    }
    offer.status = volume ? 'settled' : expired ? 'expired' : 'cancelled';
    offer.recovery = undefined;
    await savePlayer(seller, context.session, context);
    await saveOffer(offer, context);
    return { result: { id, status: offer.status, volume, tax: burnedCoins }, burnedCoins, volume };
  });
}

async function recordRecoveryFailure(offer, at, error) {
  const attempts = (offer.recovery?.attempts ?? 0) + 1;
  const delay = Math.min(3600000, 15000 * 2 ** Math.min(attempts, 8));
  const code = error instanceof RangeError ? 'unsafe-settlement-amount'
    : /^[a-z-]{1,48}$/.test(String(error.code)) ? error.code : 'settlement-error';
  await sessionTransaction(User.db.db, async session => {
    await fenceWrite(User.db.db, offer.seller, session);
    await Offer.updateOne({
      _id: offer._id, status: 'open', expiresAt: offer.expiresAt,
      'recovery.attempts': offer.recovery?.attempts ?? { $exists: false },
    }, { $set: { recovery: { attempts, code, failedAt: at, nextAt: new Date(+at + delay) } } }, { session });
  });
}

async function recoverExpired(at = new Date(), limit = 25, { clock = Date.now } = {}) {
  const expired = await Offer.find({
    status: 'open', expiresAt: { $lte: at },
    $or: [{ 'recovery.nextAt': { $exists: false } }, { 'recovery.nextAt': { $lte: at } }],
  }).sort({ expiresAt: 1, _id: 1 }).limit(limit).lean();
  const report = { examined: expired.length, settled: 0, failed: 0 };
  for (const offer of expired) {
    try {
      await close({ id: `zoo-expiry:${offer._id}`, actor: offer.seller, at, clock }, offer.kind, offer._id, true);
      report.settled++;
    } catch (error) {
      if (error.code === 'offer-unavailable') continue;
      if (error.code === 'zoo-writes-paused') break;
      await recordRecoveryFailure(offer, at, error);
      report.failed++;
    }
  }
  return report;
}

module.exports = { Offer, tradingEnabled, createTrade, tradeStep, makeListing, purchase, bid, close, recoverExpired };
