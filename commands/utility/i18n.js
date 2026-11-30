// User တစ်ဦးချင်းစီ၏ ဘာသာစကားကို RAM ထဲတွင် ခေတ္တမှတ်ထားခြင်း (Cooldown/Error စာသားများ DB မခေါ်ဘဲ မြန်မြန်ပြနိုင်ရန်)
const langCache = new Map();
const MAX_CACHE_SIZE = 5000;

function normalizeLang(raw) {
  if (!raw) return null;
  const q = String(raw).toLowerCase().trim();
  if (['mm', 'my', 'myanmar', 'burmese', 'မြန်မာ'].includes(q)) return 'mm';
  if (['en', 'eng', 'english', 'အင်္ဂလိပ်'].includes(q)) return 'en';
  return null;
}

function setLangCache(userId, lang) {
  if (!userId) return;
  const valid = lang === 'en' ? 'en' : 'mm';
  if (langCache.size >= MAX_CACHE_SIZE && !langCache.has(userId)) {
    const firstKey = langCache.keys().next().value;
    langCache.delete(firstKey);
  }
  langCache.set(userId, valid);
}

// user Object၊ userId String သို့မဟုတ် 'mm'/'en' တိုက်ရိုက်ထည့်၍ ဘာသာစကား စစ်ဆေးခြင်း
function getLang(target) {
  if (!target) return 'mm';
  if (typeof target === 'string') {
    if (target === 'en' || target === 'mm') return target;
    return langCache.get(target) || 'mm';
  }
  if (typeof target === 'object') {
    if (target.lang === 'en' || target.lang === 'mm') return target.lang;
    if (target.userId && langCache.has(target.userId)) return langCache.get(target.userId);
    if (target.id && langCache.has(target.id)) return langCache.get(target.id);
  }
  return 'mm';
}

function isEn(target) {
  return getLang(target) === 'en';
}

// ဘာသာစကားအလိုက် စာသားရွေးထုတ်ပေးမည့် အဓိက Helper Function
function L(target, mmText, enText) {
  return isEn(target) ? enText : mmText;
}

module.exports = {
  normalizeLang,
  setLangCache,
  getLang,
  isEn,
  L,
};