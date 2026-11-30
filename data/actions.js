// Social Action ၂၂ မျိုး (မြန်မာ + အင်္ဂလိပ် + GIF API Endpoint များ)
const ACTIONS = [
  { name: 'cuddle', emoji: '🥰', color: '#FF9FF3', mmVerb: 'ဖက်တွယ်ချော့မြူလိုက်ပါတယ်', enVerb: 'cuddled', nekos: 'cuddle', waifu: 'cuddle', otaku: 'cuddle' },
  { name: 'hug', emoji: '🤗', color: '#FF6B81', mmVerb: 'နွေးထွေးစွာ ဖက်လိုက်ပါတယ်', enVerb: 'hugged', nekos: 'hug', waifu: 'hug', otaku: 'hug' },
  { name: 'kiss', emoji: '💋', color: '#FF4757', mmVerb: 'နမ်းလိုက်ပါတယ်', enVerb: 'kissed', nekos: 'kiss', waifu: 'kiss', otaku: 'kiss' },
  { name: 'lick', emoji: '👅', color: '#FFA502', mmVerb: 'လျှာနဲ့လျက်လိုက်ပါတယ်', enVerb: 'licked', nekos: 'lick', waifu: 'lick', otaku: 'lick' },
  { name: 'nom', emoji: '😋', color: '#FDCB6E', mmVerb: 'ကိုက်စားချင်သလို နမ်းကိုက်လိုက်ပါတယ်', enVerb: 'nommed', nekos: 'nom', waifu: 'nom', otaku: 'nom' },
  { name: 'pat', emoji: '🖐️', color: '#70A1FF', mmVerb: 'ခေါင်းလေးပွတ်သပ်ပေးလိုက်ပါတယ်', enVerb: 'patted', nekos: 'pat', waifu: 'pat', otaku: 'pat' },
  { name: 'pats', emoji: '🫶', color: '#70A1FF', mmVerb: 'ခေါင်းလေးအသာအယာ ပွတ်ပေးလိုက်ပါတယ်', enVerb: 'gently patted', nekos: 'pat', waifu: 'pat', otaku: 'pat' },
  { name: 'poke', emoji: '👉', color: '#1E90FF', mmVerb: 'လက်ညှိုးနဲ့ တို့လိုက်ပါတယ်', enVerb: 'poked', nekos: 'poke', waifu: 'poke', otaku: 'poke' },
  { name: 'slap', emoji: '👋', color: '#E84118', mmVerb: 'ပါးရိုက်လိုက်ပါတယ်', enVerb: 'slapped', nekos: 'slap', waifu: 'slap', otaku: 'slap' },
  { name: 'stare', emoji: '👀', color: '#A4B0BE', mmVerb: 'စိုက်ကြည့်နေပါတယ်', enVerb: 'stared at', nekos: 'stare', waifu: null, otaku: 'stare' },
  { name: 'highfive', emoji: '🙌', color: '#2ED573', mmVerb: 'High-Five ရိုက်လိုက်ပါတယ်', enVerb: 'high-fived', nekos: 'highfive', waifu: 'highfive', otaku: 'highfive' },
  { name: 'bite', emoji: '🦷', color: '#FF6348', mmVerb: 'ကိုက်လိုက်ပါတယ်', enVerb: 'bit', nekos: 'bite', waifu: 'bite', otaku: 'bite' },
  { name: 'greet', emoji: '👋', color: '#5352ED', mmVerb: 'နှုတ်ဆက်လိုက်ပါတယ်', enVerb: 'greeted', nekos: 'wave', waifu: 'wave', otaku: 'wave' },
  { name: 'punch', emoji: '👊', color: '#C23616', mmVerb: 'လက်သီးနဲ့ ထိုးလိုက်ပါတယ်', enVerb: 'punched', nekos: 'punch', waifu: null, otaku: 'punch' },
  { name: 'handholding', emoji: '🤝', color: '#FDA7DF', mmVerb: 'လက်ကိုင်လိုက်ပါတယ်', enVerb: 'held hands with', nekos: 'handhold', waifu: 'handhold', otaku: 'handhold' },
  { name: 'tickle', emoji: '🤭', color: '#ECCC68', mmVerb: 'ကလိထိုးလိုက်ပါတယ်', enVerb: 'tickled', nekos: 'tickle', waifu: null, otaku: 'tickle' },
  { name: 'kill', emoji: '🔪', color: '#2F3542', mmVerb: 'အဆုံးသတ်ပစ်လိုက်ပါတယ်', enVerb: 'eliminated', nekos: 'shoot', waifu: 'kill', otaku: 'kill' },
  { name: 'hold', emoji: '🫂', color: '#FF7F50', mmVerb: 'တင်းတင်းဖက်ထားလိုက်ပါတယ်', enVerb: 'held', nekos: 'hug', waifu: 'glomp', otaku: 'hug' },
  { name: 'wave', emoji: '👋', color: '#7BED9F', mmVerb: 'လက်ပြနှုတ်ဆက်လိုက်ပါတယ်', enVerb: 'waved at', nekos: 'wave', waifu: 'wave', otaku: 'wave' },
  { name: 'boop', emoji: '👃', color: '#FF9F43', mmVerb: 'နှာခေါင်းလေးကို တို့လိုက်ပါတယ်', enVerb: 'booped', nekos: 'poke', waifu: 'poke', otaku: 'poke' },
  { name: 'snuggle', emoji: '💞', color: '#F368E0', mmVerb: 'ရင်ခွင်ထဲ တိုးဝင်ဖက်လိုက်ပါတယ်', enVerb: 'snuggled', nekos: 'cuddle', waifu: 'cuddle', otaku: 'cuddle' },
  { name: 'bully', emoji: '😈', color: '#833471', mmVerb: 'စနောက်အနိုင်ကျင့်လိုက်ပါတယ်', enVerb: 'bullied', nekos: 'baka', waifu: 'bully', otaku: 'slap' },
];

module.exports = ACTIONS;