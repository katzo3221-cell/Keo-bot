const { EmbedBuilder } = require('discord.js');
const ACTIONS = require('../../data/actions');
const { L } = require('../../utils/i18n');

// GIF API ၃ ခု (nekos.best -> waifu.pics -> otakugifs) မှ အလိုအလျောက် ရှာယူခြင်း
async function fetchActionGif(action) {
  const sources = [];

  if (action.nekos) {
    sources.push(async () => {
      const res = await fetch(`https://nekos.best/api/v2/${action.nekos}`, {
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data?.results?.[0]?.url || null;
    });
  }

  if (action.waifu) {
    sources.push(async () => {
      const res = await fetch(`https://api.waifu.pics/sfw/${action.waifu}`, {
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data?.url || null;
    });
  }

  if (action.otaku) {
    sources.push(async () => {
      const res = await fetch(`https://api.otakugifs.xyz/gif?reaction=${action.otaku}`, {
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data?.url || null;
    });
  }

  // API များကို ကျပန်းအစဉ်လိုက် စမ်းသပ်၍ GIF စုံလင်အောင် ယူခြင်း
  const shuffled = sources.sort(() => Math.random() - 0.5);
  for (const getter of shuffled) {
    try {
      const url = await getter();
      if (url) return url;
    } catch {
      // နောက် API တစ်ခုသို့ ဆက်စမ်းမည်
    }
  }
  return null;
}

module.exports = ACTIONS.map((action) => ({
  names: [action.name],
  cooldown: 4000,
  async execute(message, args, user) {
    const target = message.mentions.users.first();

    if (!target) {
      return message.reply(
        L(
          user,
          `${action.emoji} **@user** ကို Mention ခေါ်ပေးပါ! (ဥပမာ - \`K${action.name} @User\`)`,
          `${action.emoji} Please mention a user! (e.g. \`K${action.name} @User\`)`
        )
      );
    }

    if (target.id === message.author.id) {
      return message.reply(
        L(
          user,
          `${action.emoji} ကိုယ့်ကိုယ်ကိုယ် **${action.name}** လုပ်မယ့်အစား တခြားသူကို Mention ခေါ်ကြည့်ပါ!`,
          `${action.emoji} Try mentioning someone else instead of using **${action.name}** on yourself!`
        )
      );
    }

    user.actions = user.actions || {};
    const countKey = `${action.name}_${target.id}`;
    user.actions[countKey] = (Number(user.actions[countKey]) || 0) + 1;
    const totalWithTarget = user.actions[countKey];
    user.markModified('actions');

    const [gifUrl] = await Promise.all([
      fetchActionGif(action),
      user.save(),
    ]);

    const description = L(
      user,
      `${action.emoji} **${message.author.username}** က **${target.username}** ကို ${action.mmVerb}!`,
      `${action.emoji} **${message.author.username}** ${action.enVerb} **${target.username}**!`
    );

    const footerText = L(
      user,
      `စုစုပေါင်း ${totalWithTarget.toLocaleString()} ကြိမ်မြောက်`,
      `Total times: ${totalWithTarget.toLocaleString()}`
    );

    const embed = new EmbedBuilder()
      .setColor(action.color)
      .setDescription(description)
      .setFooter({ text: footerText });

    if (gifUrl) {
      embed.setImage(gifUrl);
    }

    return message.reply({ embeds: [embed] });
  },
}));