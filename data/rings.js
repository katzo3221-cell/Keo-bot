// ================= CUSTOM RING EMOJI CONFIG =================
// Discord Application Emojis တင်ပြီးပါက '<:name:id>' ဖြင့် အစားထိုးနိုင်ပါသည်
const RING_EMOJIS = {
  '041': '💍',
  '042': '<:7190stardewwedding:1579484478756225094>',
  '043': '<:594899snowmanring:1579484475556106343>',
  '044': '<a:271120diamondring:1579484473056166000>',
  '045': '<a:493409ring:1579484484099637409>',
};

// လက်ထပ်လက်စွပ် Rank ၅ ဆင့် (041 - 045)
const RINGS = [
  {
    id: 'ring1',
    code: '041',
    rank: 1,
    name: 'Silver Ring',
    mmName: 'ငွေလက်စွပ်',
    emoji: RING_EMOJIS['041'],
    price: 10000,
    color: '#C0C0C0',
  },
  {
    id: 'ring2',
    code: '042',
    rank: 2,
    name: 'Gold Ring',
    mmName: 'ရွှေလက်စွပ်',
    emoji: RING_EMOJIS['042'],
    price: 100000,
    color: '#FFD700',
  },
  {
    id: 'ring3',
    code: '043',
    rank: 3,
    name: 'Diamond Ring',
    mmName: 'စိန်လက်စွပ်',
    emoji: RING_EMOJIS['043'],
    price: 1000000,
    color: '#00E5FF',
  },
  {
    id: 'ring4',
    code: '044',
    rank: 4,
    name: 'Promise Ring',
    mmName: 'ကတိသစ္စာ လက်စွပ်',
    emoji: RING_EMOJIS['044'],
    price: 10000000,
    color: '#9B59B6',
  },
  {
    id: 'ring5',
    code: '045',
    rank: 5,
    name: 'Eternal Ring',
    mmName: 'ထာဝရလက်စွပ်',
    emoji: RING_EMOJIS['045'],
    price: 100000000,
    color: '#FF0055',
  },
];

function findRing(query) {
  if (!query) return null;
  const q = String(query).toLowerCase().trim();
  const code = /^\d{1,3}$/.test(q) ? q.padStart(3, '0') : q;
  return RINGS.find(
    (r) =>
      r.code === code ||
      r.id === q ||
      r.name.toLowerCase() === q ||
      r.mmName.toLowerCase() === q
  );
}

module.exports = { RING_EMOJIS, RINGS, findRing };