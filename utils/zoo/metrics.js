'use strict';

const { config } = require('../../data/zoo/config');
const { byId } = require('../../data/zoo/catalog');
const { User } = require('../../models/User');
const Operation = require('../../models/ZooOperation');
const Offer = require('../../models/ZooOffer');

function decimal(field) {
  return { $sum: { $toDecimal: { $ifNull: [field, 0] } } };
}

function valuation(rows) {
  let animals = 0n;
  let npcInventoryValue = 0n;
  for (const row of rows) {
    const count = BigInt(row.quantity.toString());
    animals += count;
    if (byId[row._id]?.price != null) npcInventoryValue += count * BigInt(byId[row._id].price);
  }
  return { animals: animals.toString(), npcInventoryValue: npcInventoryValue.toString() };
}

async function snapshot(since, at = new Date()) {
  if (!(since instanceof Date) || !Number.isFinite(+since) || !(at instanceof Date) || !Number.isFinite(+at)) {
    throw new RangeError('Expected metrics dates');
  }
  const userMatch = { 'zooV2.version': 2 };
  const [ledger, available, inventories, escrow] = await Promise.all([
    Operation.aggregate([
      { $match: { at: { $gte: since, $lte: at } } },
      { $group: { _id: '$kind', operations: { $sum: 1 }, mintedCoins: decimal('$mintedCoins'),
        burnedCoins: decimal('$burnedCoins'), volume: decimal('$volume') } },
      { $sort: { _id: 1 } },
    ]),
    User.aggregate([
      { $match: userMatch },
      { $project: { animals: { $objectToArray: { $ifNull: ['$zooV2.owned', {}] } } } },
      { $unwind: '$animals' },
      { $group: { _id: '$animals.k', quantity: decimal('$animals.v') } },
    ]),
    User.aggregate([
      { $match: userMatch },
      { $facet: {
        totals: [{ $count: 'players' }],
        equipment: [
          { $project: { stacks: { $objectToArray: { $ifNull: ['$zooV2.equipment', {}] } },
            equipped: { $objectToArray: { $ifNull: ['$zooV2.equipped', {}] } } } },
          { $project: { items: { $concatArrays: [
            { $map: { input: '$stacks', as: 'stack', in: { code: '$$stack.k', stored: { $sum: { $map: {
              input: { $objectToArray: '$$stack.v' }, as: 'amount', in: '$$amount.v',
            } } }, equipped: 0 } } },
            { $map: { input: '$equipped', as: 'item', in: { code: '$$item.v.code', stored: 0, equipped: 1 } } },
          ] } } },
          { $unwind: '$items' },
          { $group: { _id: '$items.code', stored: decimal('$items.stored'), equipped: decimal('$items.equipped') } },
          { $sort: { _id: 1 } },
        ],
      } },
    ]),
    Offer.aggregate([
      { $match: { status: 'open' } },
      { $facet: {
        coinHolds: [
          { $group: { _id: '$kind', outstanding: { $sum: 1 },
            heldBidCoins: decimal('$terms.bid.coins'), heldSellerCoins: decimal('$terms.seller.coins'),
            heldBuyerCoins: decimal('$terms.buyer.coins') } },
        ],
        animals: [
          { $project: { items: { $concatArrays: [
            { $objectToArray: { $ifNull: ['$terms.seller.animals', {}] } },
            { $objectToArray: { $ifNull: ['$terms.buyer.animals', {}] } },
            { $cond: [{ $eq: [{ $type: '$terms.asset.id' }, 'string'] },
              [{ k: '$terms.asset.id', v: '$terms.remaining' }], []] },
          ] } } },
          { $unwind: '$items' },
          { $group: { _id: '$items.k', quantity: decimal('$items.v') } },
        ],
        recovery: [
          { $match: { expiresAt: { $lte: at } } },
          { $group: { _id: null, overdue: { $sum: 1 }, oldest: { $min: '$expiresAt' },
            retrying: { $sum: { $cond: [{ $gt: [{ $ifNull: ['$recovery.attempts', 0] }, 0] }, 1, 0] } } } },
          { $project: { _id: 0 } },
        ],
      } },
    ]),
  ]);
  const stringify = row => Object.fromEntries(Object.entries(row).map(([key, value]) =>
    [key, value?._bsontype === 'Decimal128' ? value.toString() : value]));
  const owned = valuation(available);
  const held = valuation(escrow[0].animals);
  return {
    since, at, equipmentKinds: config.equipment.length, ledger: ledger.map(stringify),
    inventory: { ...owned, players: inventories[0].totals[0]?.players ?? 0, inEscrow: held },
    equipment: inventories[0].equipment.map(stringify), escrow: escrow[0].coinHolds.map(stringify),
    recovery: escrow[0].recovery[0] ?? { overdue: 0, retrying: 0, oldest: null },
  };
}

module.exports = { snapshot };
