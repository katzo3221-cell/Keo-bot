'use strict';

const { config } = require('../../data/zoo/config');
const { User } = require('../../models/User');
const Operation = require('../../models/ZooOperation');
const Offer = require('../../models/ZooOffer');

function decimal(field) {
  return { $sum: { $toDecimal: { $ifNull: [field, 0] } } };
}

async function snapshot(since) {
  if (!(since instanceof Date) || !Number.isFinite(+since)) throw new RangeError('Expected a metrics start date');
  const [ledger, inventories, escrow] = await Promise.all([
    Operation.aggregate([
      { $match: { at: { $gte: since } } },
      { $group: { _id: '$kind', operations: { $sum: 1 }, mintedCoins: decimal('$mintedCoins'),
        burnedCoins: decimal('$burnedCoins'), volume: decimal('$volume') } },
      { $sort: { _id: 1 } },
    ]),
    User.aggregate([
      { $match: { 'zooV2.version': 2 } },
      { $facet: {
        totals: [{ $group: { _id: null, players: { $sum: 1 }, animals: decimal('$zooCount'), npcInventoryValue: decimal('$zooValue') } }],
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
      { $group: { _id: '$kind', outstanding: { $sum: 1 },
        heldBidCoins: decimal('$terms.bid.coins'), heldSellerCoins: decimal('$terms.seller.coins'),
        heldBuyerCoins: decimal('$terms.buyer.coins') } },
    ]),
  ]);
  const stringify = row => Object.fromEntries(Object.entries(row).map(([key, value]) =>
    [key, value?._bsontype === 'Decimal128' ? value.toString() : value]));
  const data = inventories[0] ?? { totals: [], equipment: [] };
  return {
    since, equipmentKinds: config.equipment.length, ledger: ledger.map(stringify),
    inventory: stringify(data.totals[0] ?? {}), equipment: data.equipment.map(stringify), escrow: escrow.map(stringify),
  };
}

module.exports = { snapshot };
