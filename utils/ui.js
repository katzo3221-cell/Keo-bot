const { bridge: legacyDrain } = require('./legacyDrain');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, MessageFlags } = require('discord.js');
const { L } = require('./i18n');
const COLORS = Object.freeze({ purple: '#7C5CFF', economy: '#F1C40F', animals: '#2ECC71', gambling: '#E67E22', battle: '#E74C3C', marriage: '#FF8FAB' });
const fmt = n => (Number(n) || 0).toLocaleString('en-US');
function bar(value, max, size = 10) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const filled = Math.round(ratio * size);
  return '▰'.repeat(filled) + '▱'.repeat(size - filled);
}
function tabs(id, options, active) {
  return new ActionRowBuilder().addComponents(options.map(o => new ButtonBuilder().setCustomId(`${id}:${o.value}`).setLabel(o.label).setEmoji(o.emoji).setStyle(o.value === active ? ButtonStyle.Primary : ButtonStyle.Secondary)));
}
function select(id, options, active, placeholder) {
  return new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(placeholder).addOptions(options.map(o => ({ ...o, default: o.value === active }))));
}
// Bounded, owner-only menus. ACK before queries; serialize updates; discard expired work.
const menus = new Map();
const MAX_MENUS = 40;
async function openMenu(message, viewer, initial, render, onSelect, options = {}) {
  const uid = message.author.id;
  const key = `${uid}:${options.key || 'menu'}`;
  const previous = menus.get(key);
  if (previous) previous.stop('replaced');
  if (menus.size >= MAX_MENUS) menus.values().next().value.stop('capacity');
  const msg = await message.reply(await render(initial));
  // Repeat the cap after awaiting send, so concurrent sends cannot exceed it.
  const concurrent = menus.get(key);
  if (concurrent) concurrent.stop('replaced');
  if (menus.size >= MAX_MENUS) menus.values().next().value.stop('capacity');
  const collector = legacyDrain.createCollector(msg, { time: 120000, idle: 60000 });
  menus.set(key, collector);
  let busy = false;
  let pending = Promise.resolve();
  let state = initial;
  const notice = (i, text) => i.reply({ content: text, flags: MessageFlags?.Ephemeral ?? 64 }).catch(() => {});
  legacyDrain.on(collector, 'collect', i => {
    if (i.user.id !== uid) return void notice(i, L(viewer, '❌ Command ခေါ်သူသာ အသုံးပြုနိုင်ပါသည်။', '❌ Only the command sender can use this menu.'));
    if (collector.ended || busy) return void notice(i, L(viewer, '⏳ ခဏနေမှ ပြန်နှိပ်ပါ။', '⏳ Please try again shortly.'));
    busy = true;
    pending = (async () => {
      try {
        await i.deferUpdate();
        if (collector.ended) return;
        const next = await onSelect(i, state);
        if (next == null) return;
        const payload = await render(next);
        if (collector.ended) return;
        await msg.edit(payload);
        state = next;
      } catch (err) {
        console.error(`[UI:${options.key || 'menu'}]`, err);
        if (i.deferred || i.replied) await i.followUp({ content: L(viewer, '⚠️ Menu မပြောင်းနိုင်ပါ။', '⚠️ Could not change menu.'), flags: MessageFlags?.Ephemeral ?? 64 }).catch(() => {});
      } finally { busy = false; }
    })();
    return pending;
  });
  legacyDrain.on(collector, 'end', () => {
    if (menus.get(key) === collector) menus.delete(key);
    return pending.finally(() => msg.edit({ components: [] }).catch(() => {}));
  });
  return msg;
}
module.exports = { COLORS, fmt, bar, tabs, select, openMenu };
