'use strict';

const { randomUUID } = require('node:crypto');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags } = require('discord.js');
const { User } = require('../../models/User');
const { findRing } = require('../../data/rings');
const { UniqueInstance, UniqueSeason, UniqueHistory } = require('../../models/ZooUnique');
const { config } = require('../../data/zoo/config');
const catalog = require('../../data/zoo/catalog');
const skillText = require('../../data/zoo/skills');
const hunting = require('../../utils/zoo/hunting');
const rules = require('../../utils/zoo/rules');
const trade = require('../../utils/zoo/trading');
const unique = require('../../utils/zoo/unique');
const battle = require('../../utils/zoo/battleService');
const ranked = require('../../utils/zoo/ranked');
const { featureEnabled, finalEnabled } = require('../../utils/zoo/finalRules');
const { ZooTournament } = require('../../models/ZooEvents');
const events = require('../../utils/zoo/events');
const { stats, teamPower } = require('../../utils/zoo/battle');
const { CutoverError } = require('../../utils/zoo/cutover');
const { Operation, stateOf, requireZoo, ZooError } = require('../../utils/zoo/store');
const { generator, seed } = require('../../utils/zoo/random');
const { commandTelemetry } = require('../../utils/zoo/telemetry');
const { memoryPressure } = require('../../utils/zoo/memory');
const { render, reportBattleRender } = require('../../utils/zoo/render');
const { animalEmoji } = require('../../utils/zoo/discord-emoji');
const { getLuck } = require('../../utils/luck');
const { L } = require('../../utils/i18n');
const { isOwner } = require('../../utils/helpers');
const { snapshot } = require('../../utils/zoo/metrics');
const { openMenu, select } = require('../../utils/ui');
const oldShop = require('../economy/shop');

const mentions = { parse: [], repliedUser: false };
const format = n => n.toLocaleString('en-US');
const pageSize = 12;

let lastUnexpectedLog = 0;

const errors = {
  'zoo-writes-paused': ['Zoo ပြုပြင်ထိန်းသိမ်းနေပါသည်။', 'Zoo maintenance is in progress.'],
  'protected-bulk-rank': ['ဤအဆင့်ကို အစုလိုက် မရောင်းနိုင်ပါ။', 'Legendary and higher ranks cannot be bulk sold.'],
  'migration-required': ['Zoo အကောင့်ဒေတာ ပြောင်းရွှေ့နေဆဲဖြစ်သည်။', 'Your Zoo data is awaiting migration.'],
  'account-unavailable': ['အကောင့် အသုံးပြု၍ မရပါ။', 'This account is unavailable.'],
  'insufficient-coins': ['ငွေ မလုံလောက်ပါ။', 'Insufficient coins.'],
  'protected-quantity': ['လုံခြုံထားသော အရေအတွက်ကို သုံး၍မရပါ။', 'The available quantity excludes locked and reserved animals.'],
  'invalid-species': ['တိရစ္ဆာန် ID မမှန်ပါ။', 'Unknown or ineligible animal ID.'],
  'hunt-cooldown': ['အမဲထပ်မလိုက်မီ ခဏစောင့်ပါ။', 'Wait six seconds between successful hunts.'],
  'battle-cooldown': ['တိုက်ပွဲမစမီ ခဏစောင့်ပါ။', 'Your battle is on cooldown.'],
  'zone-locked': ['ဇုန်ကို မဖွင့်ရသေးပါ။', 'That destination is not unlocked.'],
  'invalid-team': ['ပိုင်ဆိုင်သော တိရစ္ဆာန် ၃ မျိုး လိုအပ်ပါသည်။', 'Choose three distinct owned species, with at most one Unique serial.'],
  'sale-confirmation': ['နောက်ဆုံးတစ်ကောင်ကို ရောင်းရန် အတည်ပြုပါ။', 'Use `ksell <id> <qty> confirm` to sell the last unreserved copy.'],
  'legacy-confirmation': ['Legacy ရောင်းရန် အတည်ပြုရပါမည်။', 'Use `ksell <id> <qty> confirm legacy` to confirm a Legacy sale.'],
  'offer-unavailable': ['ကမ်းလှမ်းချက် မရနိုင်တော့ပါ။', 'This offer is unavailable or expired.'],
  'trading-disabled': ['အရောင်းအဝယ်စနစ်ကို ဖွင့်မထားသေးပါ။', 'Trading, Market and Auction are currently disabled.'],
  'trading-locked': ['အဆင့် ၅၊ အကောင့် ၃ ရက်နှင့် အမဲလိုက်မှု ၁၀၀ လိုအပ်ပါသည်။', 'Trading requires Profile Level 5, three days of bot account age, and 100 recorded hunts.'],
  'stale-offer': ['ကမ်းလှမ်းချက် ပြောင်းသွားပါပြီ။', 'The offer changed. Check its current revision.'],
  'crate-limit': ['တစ်ကြိမ်လျှင် သေတ္တာ ၁၀ လုံးအထိ ဖွင့်ပါ။', 'Open up to ten crates per command.'],
  'missing-equipment': ['ဤပစ္စည်း အိတ်ထဲတွင် မရှိပါ။', 'You do not have that equipment and durability in storage.'],
  'auction-has-bid': ['လေလံတင်ထားပြီးဖြစ်သဖြင့် ပယ်ဖျက်၍မရပါ။', 'An auction with a valid bid cannot be cancelled.'],
  'listing-limit': ['ဆိုင် သို့မဟုတ် လေလံစာရင်း ကန့်သတ်ချက် ပြည့်နေပါသည်။', 'You reached the active listing limit.'],
  'insufficient-shards': ['Unique အပိုင်းအစ ၁,၀၀၀ လိုအပ်ပါသည်။', 'Crafting requires 1,000 Unique shards.'],
  'already-crafted': ['ဤရာသီတွင် Unique တစ်ကောင် ပြုလုပ်ပြီးပါပြီ။', 'You already crafted a Unique animal this season.'],
  'mint-unavailable': ['ဤရာသီတွင် ပြုလုပ်နိုင်သော Unique မရှိပါ။', 'This season has no available allocation for this acquisition method.'],
  'invalid-operation': ['လုပ်ဆောင်ချက် မမှန်ပါ။', 'Invalid operation.'],
  'disabled': ['ဤစနစ်ကို ဖွင့်မထားသေးပါ။', 'This mode is pending release approval.'],
};

function command(names, execute, cooldown = 3000, accountView) {
  return {
    names, cooldown,
    ...(typeof accountView === 'function' ? { authorizationOnly: accountView } : { playerFields: accountView }),
    async execute(message, args, user, alias) {
      const action = { actor: message.author.id, id: `zoo:${message.id}` };
      const tell = content => message.reply({ content, allowedMentions: mentions });
      const t = (mm, en) => L(user, mm, en);
      try {
        return await execute({ message, args, user, alias, action, tell, t });
      } catch (error) {
        if (error instanceof ZooError || error instanceof CutoverError) {
          if (commandTelemetry.hasSubscribers) commandTelemetry.publish(error.code);
          const label = errors[error.code] ?? ['လုပ်ဆောင်၍ မရပါ။', `Cannot complete this action (${error.code}).`];
          return tell(t(...label));
        }
        if (error instanceof RangeError) return tell(t('ထည့်သွင်းထားသော အရေအတွက် မမှန်ပါ။', 'Use valid inputs and positive whole-number quantities within safe limits.'));
        if (commandTelemetry.hasSubscribers) commandTelemetry.publish('failed');
        if (Date.now() - lastUnexpectedLog >= 30000) {
          lastUnexpectedLog = Date.now();
          console.error('[Zoo] Command failed', names[0], typeof error.code === 'number' ? error.code : error.name);
        }
        return tell(t('လုပ်ဆောင်ချက် အတည်မပြုနိုင်ပါ။', 'Could not confirm the action. Check your latest Zoo state before retrying.'));
      }
    },
  };
}

function skills(animal, user) {
  return [animal.active, animal.passive].map(({ code, name }) => `${code} **${name}** · ${L(user, ...skillText[code])}`).join('\n');
}

function title(animal, user) {
  return L(user, animal.nameMm ?? animal.name, animal.name);
}

function displayTeam(client, team = [], separator) {
  return team.map(entry => {
    if (Object.hasOwn(catalog.byId, entry)) return `${animalEmoji(client, entry)} \`${entry}\``;
    const match = /^\d+:([a-z0-9]+):\d+$/.exec(entry);
    if (match && catalog.byId[match[1]]?.kind === 'unique') {
      const id = match[1];
      return `${animalEmoji(client, id)} \`${id}\` (\`${entry}\`)`;
    }
    const label = /^[a-z0-9:_-]+$/i.test(entry) ? entry : '?';
    return `${animalEmoji(client, null)} \`${label}\``;
  }).join(separator);
}

function zooPages(lines) {
  const pages = [];
  let page = [];
  let length = 0;
  for (const line of lines) {
    requireZoo(line.length <= 4096, 'invalid-operation');
    if (page.length && (page.length === pageSize || length + line.length + 1 > 4096)) {
      pages.push(page.join('\n'));
      page = [];
      length = 0;
    }
    length += line.length + (page.length ? 1 : 0);
    page.push(line);
  }
  if (page.length || !pages.length) pages.push(page.join('\n'));
  return pages;
}

async function paginate(message, user, heading, lines) {
  const pages = zooPages(lines);
  const display = page => ({ embeds: [new EmbedBuilder().setColor('#7c5cff').setTitle(heading)
    .setDescription(pages[page] || L(user, 'မရှိပါ။', 'Nothing to show.')).setFooter({ text: `${page + 1}/${pages.length}` })] });
  if (pages.length === 1) return message.reply(display(0));
  const options = pages.map((_, index) => ({ label: `${L(user, 'စာမျက်နှာ', 'Page')} ${index + 1}`, value: String(index) }));
  return openMenu(message, user, 0, page => ({
    ...display(page), components: [select('zoo-page', options, String(page), L(user, 'စာမျက်နှာရွေးပါ', 'Choose page'))],
  }), i => i.isStringSelectMenu() && i.customId === 'zoo-page' && options.some(o => o.value === i.values[0])
    ? Number(i.values[0]) : null, { key: 'zoo-v2' });
}

async function viewMenu(message, user, key, heading, defaultView, views, loadRows, { allowIds = false, claimAll } = {}) {
  const initial = { view: defaultView, page: 0, ids: allowIds && /zooid|\bid\b/i.test(message.content) };
  const options = views.map(([value, label]) => ({ value, label }));
  const memo = new Map();
  async function rows(state) {
    const id = `${state.view}:${state.ids}`;
    if (memoryPressure() !== 'normal') memo.clear();
    if (memo.has(id)) return memo.get(id);
    if (memo.size >= 4) memo.delete(memo.keys().next().value);
    const result = await loadRows(state.view, state.ids);
    memo.set(id, result);
    return result;
  }
  return openMenu(message, user, initial, async state => {
    const pages = zooPages(await rows(state));
    const controls = [
      new ButtonBuilder().setCustomId(`${key}:prev`).setLabel('◀').setStyle(ButtonStyle.Secondary).setDisabled(state.page === 0),
      new ButtonBuilder().setCustomId(`${key}:next`).setLabel('▶').setStyle(ButtonStyle.Secondary).setDisabled(state.page + 1 >= pages.length),
    ];
    if (claimAll && state.view === 'REWARD') controls.push(new ButtonBuilder().setCustomId(`${key}:claim-all`)
      .setLabel(L(user, 'ဆုအားလုံးယူရန်', 'Claim All')).setStyle(ButtonStyle.Success));
    if (allowIds) controls.push(new ButtonBuilder().setCustomId(`${key}:ids`).setLabel('ID')
      .setStyle(state.ids ? ButtonStyle.Primary : ButtonStyle.Secondary));
    return {
      embeds: [new EmbedBuilder().setTitle(heading).setColor('#7c5cff')
        .setDescription(pages[state.page] || L(user, 'မရှိပါ။', 'Nothing to show.'))
        .setFooter({ text: `${state.page + 1}/${pages.length}` })],
      components: [select(key, options, state.view, L(user, 'အမျိုးအစား ရွေးပါ', 'Choose view')),
        new ActionRowBuilder().addComponents(controls)],
    };
  }, async (click, state) => {
    if (click.isStringSelectMenu() && click.customId === key && options.some(option => option.value === click.values[0])) {
      return { ...state, view: click.values[0], page: 0 };
    }
    if (!click.isButton()) return null;
    if (claimAll && state.view === 'REWARD' && click.customId === `${key}:claim-all`) {
      await claimAll(click);
      memo.clear();
      return state;
    }
    if (click.customId === `${key}:ids` && allowIds) return { ...state, ids: !state.ids, page: 0 };
    if (click.customId === `${key}:prev`) return { ...state, page: Math.max(0, state.page - 1) };
    if (click.customId === `${key}:next`) {
      const pages = zooPages(await rows(state));
      return { ...state, page: Math.min(pages.length - 1, state.page + 1) };
    }
    return null;
  }, { key });
}

async function verifyPrompt({ message, user, t }) {
  const current = await User.findOne({ userId: user.userId }).lean();
  if (!current?.amvLocked) return;
  const symbols = ['🐜','🐍','🐇','🐈','🐢','🐘','🦉','🦀'];
  const rng = generator(seed());
  const choices = [];
  while (choices.length < 4) choices.push(symbols.splice(Math.floor(rng() * symbols.length), 1)[0]);
  const target = Math.floor(rng() * choices.length);
  const buttons = choices.map(emoji => new ButtonBuilder().setCustomId(randomUUID()).setStyle(ButtonStyle.Secondary).setEmoji(emoji));
  const prompt = await message.reply({
    content: t(`အတည်ပြုရန် ${choices[target]} ကိုနှိပ်ပါ။`, `Verify your hunts by choosing ${choices[target]}.`),
    components: [new ActionRowBuilder().addComponents(buttons)],
  });
  const collector = prompt.createMessageComponentCollector({ time: 60000 });
  collector.on('collect', async click => {
    if (click.user.id !== user.userId) {
      return void click.reply({ content: t('သင့်ခလုတ် မဟုတ်ပါ။', 'This verification is for another player.'),
        flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    if (collector.ended) return;
    collector.stop('selected');
    try {
      await click.deferUpdate();
      const matched = click.customId === buttons[target].data.custom_id;
      if (matched) await hunting.verify({ actor: user.userId, id: `zoo:${click.id}` }, current.zooV2.totalHunts);
      await click.editReply({ content: matched ? t('အတည်ပြုပြီးပါပြီ။', 'Verified. You can hunt again.') :
        t('မှားနေပါသည်။ Kh ဖြင့် ထပ်ကြိုးစားပါ။', 'Wrong choice. Use Kh to retry.'), components: [] });
    } catch {
      await prompt.edit({ components: [] }).catch(() => {});
    }
  });
  collector.on('end', (_responses, reason) => {
    if (reason !== 'selected') void prompt.edit({ components: [] }).catch(() => {});
  });
}

function huntPayload(result, t, client) {
  const animals = result.caught.map(id => catalog.byId[id]);
  const highest = animals.reduce((best, animal) =>
    catalog.rankOrder.indexOf(animal.rank) > catalog.rankOrder.indexOf(best.rank) ? animal : best);
  const story = {
    L: t('မြေပြင် တုန်ခါလာပြီး တစ်စုံတစ်ခု ပေါ်လာသည်။', 'The ground trembled as something stepped into view.'),
    M: t('တောအုပ်ထဲမှ ပုံပြင်တစ်ပုဒ် အသက်ဝင်လာသည်။', 'A tale from the old forest came to life.'),
    DV: t('ရွှေရောင်အလင်း တောက်ပလာသည်။', 'Golden light broke through the canopy.'),
    CL: t('ကြယ်များ နီးကပ်လာသည်။', 'The stars drew close enough to touch.'),
  }[highest.rank] ?? t('လမ်းကြောင်းနောက်လိုက်ပြီး တိရစ္ဆာန်များ တွေ့ခဲ့သည်။', 'You followed the tracks and found wildlife.');
  const items = result.drop ? [t(`ပစ္စည်း တွေ့ရှိသည် · ${result.drop}`, `Equipment found · ${result.drop}`)] : [];
  const warnings = result.warnings.map(item => item.durability
    ? t(`${item.code} အသုံး ၃ ကြိမ် ကျန်သည်။`, `${item.code} has three uses left.`)
    : t(`${item.code} ပျက်သွားပြီ။`, `${item.code} broke.`));
  const news = result.discovered.length ? [t('မျိုးစိတ်အသစ်', 'New discoveries') +
    ' · ' + result.discovered.map(id => animalEmoji(client, id)).join(' ')] : [];
  const quest = result.questComplete ? t('အမဲလိုက် နေ့စဉ်တာဝန် ပြည့်ပါပြီ။', 'Daily hunting quest complete.') : '';
  const text = [story, animals.map(animal => animalEmoji(client, animal.id)).join(' '), ...news, ...items, ...warnings, quest, result.levelUpText].filter(Boolean).join('\n');
  const color = result.unique ? '#dc68ff' : { DV: '#f5c451', CL: '#643ab7' }[highest.rank];
  if (!color) return { content: text, allowedMentions: mentions };
  const label = result.unique ? `${catalog.byId[result.unique.speciesId].name} · ${result.unique.id}` : story;
  return { embeds: [new EmbedBuilder().setColor(color).setTitle(label).setDescription(text)], allowedMentions: mentions };
}

const replacements = [
  command(['hunt', 'h'], async ctx => {
    const { action, message, user, t } = ctx;
    stateOf(user);
    if (user.amvLocked) return verifyPrompt(ctx);
    const result = await hunting.hunt(action);
    await message.reply(huntPayload(result, t, message.client));
    if (result.verification) return verifyPrompt(ctx);
  }, 6000, () => true),
  command(['zoo', 'z', 'zooid'], async ({ message, args, user, t }) => {
    const target = message.mentions.users.first();
    const account = target ? await User.findOne({ userId: target.id }).lean() : user;
    const zoo = stateOf(account);
    const filters = args.filter(arg => !arg.startsWith('<@') && arg.toLowerCase() !== 'id');
    const option = filters.join(' ').toUpperCase();
    const filter = option === 'UNQ' ? 'UNIQUE' : rules.parseRank(filters) ?? (option || 'ALL');
    const options = [['ALL', t('အားလုံး', 'All ranks')], ['LEGACY','Legacy'], ['UNIQUE','Unique'],
      ...catalog.rankOrder.map(rank => [rank, rank])];
    requireZoo(options.some(([id]) => id === filter), 'invalid-species');
    return viewMenu(message, user, 'zoo-v2', t('တိရစ္ဆာန်ရုံ', 'Zoo'), filter, options, async (view, showId) => {
      if (view === 'UNIQUE') {
        const instances = await UniqueInstance.find({ owner: account.userId }).sort({ _id: 1 }).lean();
        return instances.map(entry => `${animalEmoji(message.client, entry.speciesId)} ${entry._id}${entry.escrow ? ' 🔒' : ''}`);
      }
      const rows = [];
      for (const rank of view === 'ALL' ? catalog.rankOrder : [view]) {
        const pool = rank === 'LEGACY' ? catalog.legacy : catalog.byRank[rank];
        const owned = pool.filter(animal => zoo.owned[animal.id] > 0);
        for (let i = 0; i < owned.length; i += 5) {
          rows.push(`**${rank}**  ${owned.slice(i, i + 5).map(animal =>
            `${animalEmoji(message.client, animal.id)} ×${zoo.owned[animal.id]}${showId ? ` \`${animal.id}\`` : ''}`).join('  ')}`);
        }
      }
      return rows;
    }, { allowIds: true });
  }, 3000, { 'zooV2.owned': 1 }),
  command(['col', 'collection', 'dex', 'pokedex'], async ({ message, args, user, t }) => {
    const target = message.mentions.users.first();
    let zoo = stateOf(target ? await User.findOne({ userId: target.id }).lean() : user);
    let data = rules.collection(zoo);
    const filters = args.filter(arg => !arg.startsWith('<@'));
    const filter = rules.parseRank(filters) ?? (filters.join(' ').toUpperCase() || 'ALL');
    const options = [
      ['ALL',t('မျိုးစိတ်များ', 'Species')], ['MILESTONE',t('မှတ်တိုင်', 'Milestones')], ['RANK',t('အဆင့်', 'Ranks')],
      ['ZONE',t('ဇုန်', 'Zones')], ['LEGACY','Legacy'], ['UNIQUE','Unique'], ['REWARD',t('ဆုများ', 'Rewards')],
      ...catalog.rankOrder.map(rank => [rank, rank]),
    ];
    requireZoo(options.some(([id]) => id === filter), 'invalid-species');
    return viewMenu(message, user, 'zoo-collection', `${t('စုဆောင်းမှု', 'Collection')} · ${data.count}/150${data.title ? ` · ${data.title}` : ''}`,
      filter, options, view => {
        if (['RANK','ZONE','MILESTONE','REWARD'].includes(view)) {
          return data.rewards.filter(entry => view === 'REWARD' || entry.id.startsWith(view.toLowerCase()))
            .map(entry => `${entry.claimed ? '✅' : entry.earned ? '🎁' : '🔒'} ${entry.id} · ${format(entry.coins)}`);
        }
        const pool = view === 'LEGACY' ? catalog.legacy : view === 'UNIQUE' ? catalog.unique :
          catalog.byRank[view] ?? catalog.active;
        return pool.map(animal => zoo.discoveries[animal.id]
          ? `${animalEmoji(message.client, animal.id)} ${title(animal, user)} · \`${animal.id}\``
          : `❔ ${t('မတွေ့ရသေးပါ', 'Undiscovered')} · ${animal.rank}`);
      }, { claimAll: !target || target.id === user.userId ? async click => {
        let content;
        try {
          const result = await hunting.claimCollection({ actor: click.user.id, id: `zoo:${click.id}` }, 'all');
          zoo = stateOf(await User.findOne({ userId: user.userId }).lean());
          data = rules.collection(zoo);
          content = t(`ဆုရရှိသည် · +${format(result.coins)} coins`, `Claimed +${format(result.coins)} coins.`);
        } catch (error) {
          if (error.code !== 'no-rewards') throw error;
          content = t('ယူနိုင်သော ဆုမရှိသေးပါ။', 'No unclaimed collection rewards.');
        }
        await click.followUp({ content, flags: MessageFlags.Ephemeral });
      } : undefined });
  }, 3000, { 'zooV2.discoveries': 1, 'zooV2.claimed': 1 }),
  command(['sell', 'sellall'], async ({ alias, args, user, action, message, tell, t }) => {
    const zoo = stateOf(user);
    const [mode, qty, ...flags] = args;
    if (mode === 'history') {
      const history = await Operation.find({ actor: user.userId, kind: 'npc-sale' }).sort({ at: -1 }).limit(100).lean();
      return paginate(message, user, t('ရောင်းချမှု မှတ်တမ်း', 'Sales history'),
        history.map(entry => `${entry.at.toISOString().slice(0, 10)} · +${format(entry.result.coins)} · ${entry.result.sales.length} species`));
    }
    if (mode === 'settings') {
      if (!['on','off'].includes(qty)) return tell(`Keep one: ${zoo.keepOne ? 'ON' : 'OFF'} · \`ksell settings on|off\``);
      await hunting.sellSettings(action, qty === 'on');
      return tell(t('ဆက်တင် သိမ်းဆည်းလိုက်ပါပြီ။', 'Sale setting saved.'));
    }
    const rank = rules.parseRank(args);
    const smart = ['smart', 'all'].includes(mode?.toLowerCase()) || alias === 'sellall' || Boolean(rank);
    if (!smart && !mode) return tell('`ksell <id> <quantity> [confirm] [legacy]` · `ksell smart`');
    const result = await hunting.sell(action, { id: mode?.toLowerCase(), count: qty ?? 1, rank, smart, confirmed: flags.includes('confirm'),
      legacyConfirmed: flags.includes('confirm') && flags.includes('legacy') });
    return tell(t(`ရောင်းချပြီး · +${format(result.coins)} coins`, `Sold · +${format(result.coins)} coins`));
  }),
  command(['open','box','lc'], async ({ action, args, message, tell, t }) => {
    const [first, second] = args;
    const quantity = ['000','0','lc','lucky','crate','crates','box'].includes(first?.toLowerCase()) ? second : first;
    const result = await hunting.openCrates(action, quantity ?? 1);
    return tell([`${t('သေတ္တာ ဖွင့်ပြီး', 'Opened crates')} ×${result.quantity} · +${format(result.coins)} coins · +${result.exp} EXP`,
      result.animals.map(id => animalEmoji(message.client, id)).join(' '), result.items.join(' '),
      result.discoveries.length ? `${t('မျိုးစိတ်အသစ်', 'New discoveries')} · ${result.discoveries.join(', ')}` : '',
      result.levelUpText].filter(Boolean).join('\n'));
  }),
  command(['shop'], async ({ args, message, user, t }) => {
    if (['ring','rings'].includes(args[0])) return oldShop[0].execute(message, args, user);
    return paginate(message, user, t('ပစ္စည်းဆိုင်', 'Equipment shop'), config.equipment.filter(item => item.price != null)
      .map(item => `\`${item.code}\` · ${item.type} ${item.rank} · ${format(item.price)} coins`));
  }),
  command(['buy'], async ({ args, action, message, user, tell, t }) => {
    if (findRing(args[0])) {
      if (args[1] != null) rules.positiveInt(args[1]);
      return oldShop[1].execute(message, args, user);
    }
    if (!hunting.itemByAlias(args[0])) return tell('`kbuy <equipment-id|ring-id> [quantity]`');
    const result = await hunting.buyEquipment(action, args[0], args[1] ?? 1);
    return tell(t(`ဝယ်ယူပြီး · ${result.code} ×${result.quantity}`, `Purchased \`${result.code}\` ×${result.quantity}. Equip it with \`kequip ${result.code}\`.`));
  }),
  command(['use','equip'], async ({ args, action, tell, t }) => {
    if (!args[0]) return tell('`kequip <code> [remaining durability]`');
    const item = await hunting.equipItem(action, args[0], args[1] == null ? undefined : rules.positiveInt(args[1]));
    return tell(t(`တပ်ဆင်ပြီး · ${item.code}`, `Equipped \`${item.code}\` · ${item.durability} uses left.`));
  }, 3000, () => true),
  command(['inv','inventory','bag'], async ({ message, args, user, t }) => {
    if (args[0] === 'rings') return oldShop[3].execute(message, args, user);
    const zoo = stateOf(user);
    return paginate(message, user, t('ပစ္စည်းအိတ်', 'Equipment inventory'), [
      `🎁 \`000\` ×${user.boxes ?? 0}`,
      ...Object.entries(zoo.equipped).map(([type, item]) => `✓ ${type} · \`${item.code}\` · ${item.durability}`),
      ...Object.entries(zoo.equipment).flatMap(([code, stack]) => Object.entries(stack).map(([durability, quantity]) =>
        `\`${code}\` · ${durability} uses ×${quantity}`)),
      ...Object.entries(user.rings ?? {}).filter(([, count]) => count > 0).map(([id, count]) => `💍 ${id} ×${count}`),
    ]);
  }, 3000, { boxes: 1, rings: 1, storedItems: 1, items: 1, 'zooV2.equipped': 1, 'zooV2.equipment': 1 }),
  command(['team','select'], async ({ args, user, action, message, tell, t }) => {
    const zoo = stateOf(user);
    const empty = t('အသင်း မရှိသေးပါ။', 'No team selected.');
    if (!args.length) return tell(displayTeam(message.client, zoo.team, ' · ') || `${empty} \`kteam <id> <id> <id>\``);
    const subcommand = args[0].toLowerCase();
    const picks = ['add', 'set'].includes(subcommand) ? args.slice(1) : args;
    requireZoo(picks.length > 0, 'invalid-team');
    const result = await battle.setTeam(action, subcommand === 'clear' ? [] : picks);
    const selected = displayTeam(message.client, result.team, ' · ');
    return tell(selected ? `${t('အသင်း သိမ်းဆည်းပြီးပါပြီ။', 'Team saved.')} ${selected}` :
      t('အသင်းကို ဖျက်လိုက်ပါပြီ။', 'Team cleared.'));
  }, 3000, { 'zooV2.team': 1 }),
];

async function showBattle(ctx, result) {
  const { message, t } = ctx;
  const { outcome } = result;
  const winner = outcome.winner === null ? t('သရေ', 'Draw') : t(`အသင်း ${outcome.winner + 1} အနိုင်`, `Team ${outcome.winner + 1} wins`);
  const status = `${winner} · ${outcome.rounds} ${t('အလှည့်', 'rounds')}`;
  const summary = outcome.teams.map(team => team.map(unit =>
    `${animalEmoji(message.client, unit.id)} ${unit.hp}/${unit.maxHp}`).join(' · ')).join('\n');
  const reward = result.coins || result.battleExp || result.profileExp || Number.isInteger(result.crates) && result.crates
    ? `\n+${result.coins ?? 0} coins · +${result.battleExp ?? 0} Battle EXP · +${result.profileExp ?? 0} Profile EXP${result.crates ? ` · +${result.crates} crate` : ''}` : '';
  const content = `${result.label ? result.label + '\n' : ''}${status}\n${summary}${reward}${result.levelUpText ?? ''}`;
  const png = await render(outcome);
  if (png) {
    const started = performance.now();
    try {
      const reply = await message.reply({ content, files: [{ attachment: png, name: 'battle.png' }], allowedMentions: mentions });
      reportBattleRender('attachment-sent', { durationMs: Math.round(performance.now() - started), pngBytes: png.length });
      return reply;
    } catch (error) {
      reportBattleRender('attachment-failed', { durationMs: Math.round(performance.now() - started),
        discordCode: Number.isSafeInteger(error?.code) ? error.code : undefined,
        httpStatus: Number.isSafeInteger(error?.status) ? error.status : undefined });
    }
  }
  return ctx.tell(content);
}

replacements.push(command(['battle','b'], async ctx => {
  const { args, user, message, tell, action, t } = ctx;
  const [mode, id] = args;
  if (mode === 'team' || mode === 'select') {
    const teamCommand = replacements.find(command => command.names[0] === 'team');
    return teamCommand.execute(message, args.slice(1), user);
  }
  if (mode === 'history') {
    const records = await battle.BattleRecord.find({ players: user.userId }).sort({ at: -1 }).limit(100).lean();
    return paginate(message, user, t('တိုက်ပွဲ မှတ်တမ်း', 'Battle history'), records.map(record =>
      `${record.at.toISOString().slice(0, 10)} · ${record.mode} · ${record.outcome.rounds} rounds · ${record._id}`));
  }
  if (mode === 'skills') {
    const animal = Object.hasOwn(catalog.byId, id) && catalog.byId[id];
    requireZoo(animal && stateOf(user).discoveries[id], 'invalid-species');
    return tell(`${animalEmoji(message.client, animal.id)} ${title(animal, user)} · ${skills(animal, user)}`);
  }
  if (mode === 'stats') {
    const team = stateOf(user).team;
    const serials = await UniqueInstance.find({ _id: { $in: team }, owner: user.userId }).lean();
    const ids = team.map(entry => catalog.byId[entry]?.id ?? serials.find(serial => serial._id === entry)?.speciesId);
    const power = ids.every(Boolean) ? Math.round(teamPower(ids, user.battleLevel)) : 0;
    return tell(`Battle Lv. ${user.battleLevel} · EXP ${user.battleExp} · CPR ${power}`);
  }
  if (mode === 'accept') return showBattle(ctx, await battle.acceptChallenge(action, id));
  const rival = message.mentions.users.first();
  if (rival) {
    const result = await battle.challenge(action, rival.id);
    return tell(t('တိုက်ပွဲ ဖိတ်ခေါ်ချက် ပို့ပြီး။', 'Battle challenge created.') + ` \`kbattle accept ${result.id}\``);
  }
  return showBattle(ctx, await battle.pve(action, mode === 'solo' ? args[1] ?? 'easy' : mode ?? 'easy'));
}, 3000, (message, args) => !message.mentions.users.first() &&
  (!args[0] || args[0] === 'solo' || Object.hasOwn(config.battle.pve, args[0]))));

const statsCache = new Map();
async function queryGlobalStats(animal) {
  let totals;
  if (animal.kind === 'unique') {
    const [row] = await UniqueInstance.aggregate([
      { $match: { speciesId: animal.id } }, { $group: { _id: '$owner', quantity: { $sum: 1 } } },
      { $group: { _id: null, supply: { $sum: '$quantity' }, owners: { $sum: 1 } } },
    ]);
    totals = row;
  } else {
    const quantity = `zooV2.owned.${animal.id}`;
    const [row] = await User.aggregate([
      { $project: { _id: 0, owner: '$userId', quantity: { $ifNull: [`$${quantity}`, 0] } } },
      { $match: { quantity: { $gt: 0 } } },
      { $unionWith: { coll: 'animal_escrows', pipeline: [
        { $match: { status: 'open' } },
        { $project: { entries: [
          { owner: '$seller', quantity: { $ifNull: [`$terms.seller.animals.${animal.id}`, 0] } },
          { owner: '$buyer', quantity: { $ifNull: [`$terms.buyer.animals.${animal.id}`, 0] } },
          { owner: '$seller', quantity: { $cond: [{ $eq: ['$terms.asset.id', animal.id] }, '$terms.remaining', 0] } },
        ] } },
        { $unwind: '$entries' }, { $replaceWith: '$entries' }, { $match: { quantity: { $gt: 0 } } },
      ] } },
      { $group: { _id: '$owner', quantity: { $sum: '$quantity' } } },
      { $group: { _id: null, supply: { $sum: '$quantity' }, owners: { $sum: 1 } } },
    ]);
    totals = row;
  }
  return { supply: totals?.supply ?? 0, owners: totals?.owners ?? 0,
    discovered: await User.countDocuments({ [`zooV2.discoveries.${animal.id}`]: { $exists: true } }) };
}

async function globalStats(animal) {
  const cached = statsCache.get(animal.id);
  if (cached?.pending) return cached.pending;
  if (cached?.until > Date.now()) return cached.value;
  const pending = queryGlobalStats(animal);
  statsCache.set(animal.id, { pending });
  try {
    const value = await pending;
    statsCache.set(animal.id, { until: Date.now() + 600000, value });
    return value;
  } catch (error) {
    statsCache.delete(animal.id);
    throw error;
  }
}

function bundle(args) {
  const assets = { coins: 0, animals: {}, serials: [] };
  for (const arg of args) {
    const [key, quantity, rest] = arg.split('=');
    requireZoo(rest === undefined && quantity !== undefined, 'invalid-operation');
    if (key === 'coins') assets.coins = rules.positiveInt(quantity);
    else if (key === 'serial') assets.serials.push(quantity);
    else {
      requireZoo(Object.hasOwn(catalog.byId, key) && !Object.hasOwn(assets.animals, key), 'invalid-species');
      assets.animals[key] = rules.positiveInt(quantity);
    }
  }
  return assets;
}

function showOffer(result) {
  return Object.entries(result).map(([key, value]) => `${key} ${value}`).join(' · ');
}

const commands = [
  command(['zoostats'], async ({ user, message, tell, t }) => {
    if (!isOwner(user.userId)) return tell(t('Bot Owner သာ အသုံးပြုနိုင်ပါသည်။', 'This command is for bot owners.'));
    const at = new Date();
    const since = new Date(`${unique.myanmarDay(at)}T00:00:00+06:30`);
    const result = await snapshot(since, at);
    const count = value => BigInt(value).toLocaleString('en-US');
    return paginate(message, user, t('Zoo နေ့စဉ် စာရင်း', 'Zoo daily metrics'), [
      `${t('အိတ် / သိမ်းဆည်း', 'Available / escrowed')} · ${count(result.inventory.animals)} / ${count(result.inventory.inEscrow.animals)}`,
      `${t('တန်ဖိုး', 'NPC inventory value')} · ${count(result.inventory.npcInventoryValue)} / ${count(result.inventory.inEscrow.npcInventoryValue)}`,
      `${t('ဆိုင်းငံ့ထားသော ကမ်းလှမ်းချက်', 'Overdue escrow')} · ${result.recovery.overdue} · ${result.recovery.retrying} retrying`,
      ...result.ledger.map(row => `${row._id} · +${count(row.mintedCoins)} · −${count(row.burnedCoins)} · ${t('ပမာဏ', 'volume')} ${count(row.volume)}`),
      ...result.equipment.map(item => `${item._id} · ${count(item.stored)} ${t('အိတ်ထဲ', 'stored')} · ${count(item.equipped)} ${t('တပ်ဆင်', 'equipped')}`),
    ]);
  }),
  command(['pity'], ({ user, tell }) => {
    const zoo = stateOf(user);
    return tell(Object.entries(config.pity).map(([rank, [soft, hard]]) =>
      `${rank} · ${zoo.pity[rank]}/${hard} · soft ${soft}`).join('\n'));
  }),
  command(['map','zone'], ({ user, t, tell }) => {
    const zoo = stateOf(user);
    const unlocked = rules.unlockedZones(user.level, rules.discoveredActive(zoo).length);
    return tell(config.zones.map(zone => `${zone.id === zoo.zone ? '📍' : unlocked.includes(zone) ? '✓' : '🔒'} ${zone.id} ${zone.name} · ${t('အဆင့်', 'Lv.')} ${zone.level} · ${zone.discoveries}`).join('\n'));
  }),
  command(['travel'], async ({ action, args, tell, t }) => {
    if (!args[0]) return tell('`ktravel <01–10|random>`');
    const result = await hunting.travel(action, args[0]);
    return tell(t(`ရောက်ရှိသည် · ${result.zone}`, `Zone ${result.zone} · ${result.cost} coins`));
  }),
  command(['target'], async ({ action, args, tell, user }) => {
    if (!args[0]) return tell(stateOf(user).targets[stateOf(user).zone] ?? '`ktarget <animalId|off>` · Zone 09 or 10');
    const result = await hunting.selectTarget(action, args[0]);
    return tell(`🎯 ${result.target ?? 'OFF'}`);
  }),
  command(['claim'], async ({ action, args, tell, t }) => {
    if (args[0] !== 'collection' || !args[1]) return tell('`kclaim collection <all|reward-id>`');
    const result = await hunting.claimCollection(action, args[1]);
    return tell(t(`ဆုရရှိသည် · +${format(result.coins)} coins`, `Claimed ${result.rewards.length} rewards · +${format(result.coins)} coins`));
  }),
  command(['achievements'], ({ user, message, t }) => paginate(message, user, t('အောင်မြင်မှုများ', 'Collection achievements'),
    rules.collection(stateOf(user)).rewards.filter(reward => reward.title).map(reward =>
      `${reward.earned ? '✓' : '🔒'} ${reward.title} · ${format(reward.coins)}`))),
  command(['animal'], async ({ args, user, message, t, tell }) => {
    const animal = Object.hasOwn(catalog.byId, args[0]) && catalog.byId[args[0]];
    requireZoo(animal, 'invalid-species');
    const zoo = stateOf(user);
    const discovery = zoo.discoveries[animal.id];
    if (!discovery) return tell(t('❔ ဤမျိုးစိတ်ကို မတွေ့ရသေးပါ။', '❔ This species is undiscovered.'));
    const effective = stats(animal, user.battleLevel);
    const data = await globalStats(animal);
    const owned = animal.kind === 'unique' ? await UniqueInstance.countDocuments({ speciesId: animal.id, owner: user.userId }) : zoo.owned[animal.id] ?? 0;
    const index = catalog.rankOrder.indexOf(animal.rank);
    const effectiveZone = rules.unlockedZones(user.level, rules.discoveredActive(zoo).length)
      .some(zone => zone.id === zoo.zone) ? zoo.zone : '01';
    const social = (await getLuck(user.userId, null, { expiring: true })).effect;
    const adjusted = rules.rankWeights({ clover: (rules.equipment[zoo.equipped.clover?.code]?.bonus ?? 0) / 100, social, pity: zoo.pity });
    for (const rank of ['DV','M','L']) {
      if (zoo.pity[rank] + 1 < config.pity[rank][1]) continue;
      const minimum = catalog.rankOrder.indexOf(rank);
      adjusted[minimum] += adjusted.splice(0, minimum, ...Array(minimum).fill(0)).reduce((a, b) => a + b, 0);
      break;
    }
    let rate = animal.kind === 'active' ? `\n${t('ရနိုင်ခြေ မူလ / ကိုယ်ပိုင်', 'Drop base / personal')} · ${(rules.baseWeights[index] / catalog.byRank[animal.rank].length).toFixed(5)}% / ${(adjusted[index] * rules.speciesProbability(animal, effectiveZone, zoo.targets[effectiveZone])).toFixed(5)}%` : '';
    if (animal.kind === 'legacy') rate = '\n' + t('Legacy ကို အမဲလိုက်ခြင်းနှင့် သေတ္တာမှ မရနိုင်ပါ။', 'Legacy animals are unavailable from hunts and crates.');
    if (animal.kind === 'unique') {
      const now = new Date();
      const season = await UniqueSeason.findOne({ _id: config.unique.season, startsAt: { $lte: now }, endsAt: { $gt: now } }).lean();
      const remaining = animal => config.allocations[animal.id][0] - (season?.counts?.[animal.id]?.hunt ?? 0);
      const pool = catalog.unique.reduce((sum, entry) => sum + remaining(entry), 0);
      const personal = season && unique.eligible(user, zoo) && pool
        ? config.hunt.uniqueChance * 100 * remaining(animal) / pool : 0;
      rate = '\n' + t(
        `အမဲလိုက်မှုတစ်ကြိမ် Unique တွေ့နိုင်ခြေ 0.001% · ဤမျိုးစိတ် ${personal.toFixed(7)}%`,
        `Unique encounter: 0.001% per eligible hunt · This species now: ${personal.toFixed(7)}%`
      );
    }
    return tell([
      `${animalEmoji(message.client, animal.id)} **${title(animal, user)}** · \`${animal.id}\` · ${animal.rank}`,
      `HP ${animal.hp}→${effective.hp} · ATK ${animal.atk}→${effective.atk} · DEF ${animal.def}→${effective.def} · SPD ${animal.spd} · CRIT/ACC/EVA ${effective.crit}/${effective.acc}/${effective.eva}`,
      `${skills(animal, user)}${rate}`,
      `${t('တွေ့ရှိမှု', 'Discovery')} · ${discovery.source} · ${discovery.at?.toISOString().slice(0, 10) ?? t('အချိန်မသိရ', 'Date unknown')}`,
      `${t('ပိုင်ဆိုင်မှု / ကမ္ဘာလုံးဆိုင်ရာ', 'Owned / global supply')} · ${owned} / ${data.supply} · ${data.owners} owners · ${data.discovered} historical discoveries`,
      data.supply <= 5 ? t('ရှားပါးသော ရောင်းလိုအား', 'Scarce supply') : t('တွေ့နိုင်သော ရောင်းလိုအား', 'Established supply'),
    ].join('\n'));
  }, 3000, { level: 1, battleLevel: 1, 'zooV2.owned': 1, 'zooV2.discoveries': 1, 'zooV2.equipped': 1,
    'zooV2.pity': 1, 'zooV2.zone': 1, 'zooV2.targets': 1 }),
  ...['lock','unlock'].map(name => command([name], async ({ args, action, tell }) =>
    tell(showOffer(await hunting.changeLock(action, args[0], name === 'unlock' ? 0 : rules.positiveInt(args[1] ?? 1)))))),
  command(['trade'], async ({ args, action, message, user, tell }) => {
    const [step, id, revision, ...offer] = args;
    if (step !== 'view' && step !== 'cancel') requireZoo(trade.tradingEnabled(), 'trading-disabled');
    if (step === 'start') return tell(showOffer(await trade.createTrade(action, message.mentions.users.first()?.id, bundle(args.slice(2)))));
    if (step === 'cancel') return tell(showOffer(await trade.close(action, 'trade', id)));
    if (['offer','accept','confirm'].includes(step)) return tell(showOffer(await trade.tradeStep(action, id, step, revision, bundle(offer))));
    if (step === 'view') {
      const row = await trade.Offer.findOne({ _id: id, kind: 'trade', $or: [{ seller: user.userId }, { buyer: user.userId }] }).lean();
      requireZoo(row, 'offer-unavailable');
      return tell(`${row.status} · revision ${row.terms.version}\nSeller ${JSON.stringify(row.terms.seller)}\nBuyer ${JSON.stringify(row.terms.buyer)}`);
    }
    return tell('`ktrade start @player ant=2 coins=50` · `ktrade view <id>` · `ktrade offer|accept|confirm <id> <revision> [asset=qty]`');
  }),
  ...['market','auction'].map(kind => command([kind], async ({ action, args, message, user, tell }) => {
    const [step, id, qty, price, duration] = args;
    if (step === 'view') {
      const row = await trade.Offer.findOne({ _id: id, kind,
        $or: [{ seller: user.userId }, { 'terms.bid.bidder': user.userId }] }).lean();
      requireZoo(row, 'offer-unavailable');
      return tell(`${row.status} · \`${row.terms.asset.id ?? row.terms.asset.serial}\` ×${row.terms.remaining} · ${format(row.terms.bid?.coins ?? row.terms.unit)} coins`);
    }
    if (step !== 'cancel') requireZoo(trade.tradingEnabled(), 'trading-disabled');
    if (step === 'list') {
      const asset = id?.includes(':') ? { serial: id, quantity: qty } : { id, quantity: qty };
      return tell(showOffer(await trade.makeListing(action, kind, asset, price, Number(duration))));
    }
    if (step === 'cancel') return tell(showOffer(await trade.close(action, kind, id)));
    if (step === 'buy' && kind === 'market') return tell(showOffer(await trade.purchase(action, id, qty ?? 1)));
    if (step === 'bid' && kind === 'auction') return tell(showOffer(await trade.bid(action, id, qty)));
    const offers = await trade.Offer.find({ kind, status: 'open', expiresAt: { $gt: new Date() } }).sort({ expiresAt: 1 }).limit(100).lean();
    return paginate(message, user, kind === 'market' ? 'Marketplace' : 'Auctions', [
      `\`k${kind} list <id|serial> <qty> <price>${kind === 'auction' ? ' <hours>' : ''}\``,
      ...offers.map(row => `\`${row._id}\` · ${row.terms.asset.id ?? row.terms.asset.serial} ×${row.terms.remaining} · ${format(row.terms.bid?.coins ?? row.terms.unit)} coins`),
    ]);
  })),
  command(['formation'], async ({ action, user, args, message, tell, t }) => {
    const zoo = stateOf(user);
    if (!args.length) {
      const team = displayTeam(message.client, zoo.team, ' / ');
      return tell(team ? `${t('ရှေ့ / နောက် / နောက်', 'Front / Back / Back')} · ${team}` :
        t('အသင်း မရှိသေးပါ။', 'No team selected.'));
    }
    requireZoo(zoo.team?.length === 3 && args.length === 3 && new Set(args).size === 3 &&
      args.every(x => /^(1|2|3)$/.test(x)), 'invalid-team');
    const result = await battle.setTeam(action, args.map(position => zoo.team[Number(position)-1]));
    return tell(displayTeam(message.client, result.team, ' / '));
  }, 3000, { 'zooV2.team': 1 }),
  command(['strategy'], async ({ args, action, user, tell }) => {
    if (!args[0]) return tell(`${stateOf(user).strategy} · \`kstrategy balanced|aggressive|defensive|assassin|counter\``);
    return tell(showOffer(await battle.setStrategy(action, args[0])));
  }),
  command(['training'], async ctx => showBattle(ctx, await battle.pve(ctx.action, ctx.args[0] ?? 'easy', true))),
  command(['ranked'], async ctx => {
    const { args, action, tell, t } = ctx;
    let policy;
    try { policy = ranked.approvedPolicy(); }
    catch (error) { return tell(error.code ?? 'Ranked configuration is unavailable.'); }
    if (!policy) return tell(t('အဆင့်သတ်မှတ်တိုက်ပွဲများကို ဖွင့်မထားသေးပါ။', 'Ranked matching is disabled pending release.'));
    if (args[0] === 'join' || args[0] === 'cancel') return tell(showOffer(await ranked.participate(action, args[0], policy)));
    if (args[0] === 'history') {
      const result = await ranked.queueStatus(action.actor);
      return tell(result.history.slice(-10).map(entry => `Season ${entry.season} · ${entry.title} · ${entry.rating}`).join('\n') ||
        t('ရာသီ မှတ်တမ်း မရှိသေးပါ။', 'No completed ranked seasons.'));
    }
    if (args[0] === 'status') {
      const result = await ranked.queueStatus(action.actor);
      return tell([
        result.searching ? t('ပြိုင်ဘက်ရှာနေသည်။', 'Searching for an opponent.')
          : t('တန်းစီ စောင့်ဆိုင်းနေခြင်း မရှိပါ။', 'No active queue ticket.'),
        result.rating === undefined ? null : `${ranked.tier(result.rating)} · ${result.rating}`,
        '`kbattle history`',
      ].filter(Boolean).join(' · '));
    }
    if (args[0] === 'match') {
      const result = await ranked.search(action, policy);
      if (result.outcome) {
        await showBattle(ctx, result);
        return tell(result.rating.map(value => `${ranked.tier(value)} · ${value}`).join(' / '));
      }
      return tell(showOffer(result));
    }
    return tell('`kranked join` · `kranked status` · `kranked cancel`');
  }),
  command(['boss'], async ctx => {
    const { args, action, tell, t } = ctx;
    if (!featureEnabled('BOSS')) return tell(t('Boss ဆုစနစ်ကို ဖွင့်မထားသေးပါ။', 'Boss battles are disabled pending release.'));
    const period = args[0] ?? 'daily';
    if (args[1] === 'fight') return showBattle(ctx, await events.fightBoss(action, period));
    const event = await events.bossStatus(period, new Date(), action.actor);
    if (!event) return tell(t('Boss မရှိသေးပါ။', 'No boss is scheduled.'));
    const attempts = t(`ကျန်ရှိသော ကြိုးစားမှု ${event.remaining}/3`, `${event.remaining}/3 attempts remaining`);
    if (period === 'daily') return tell(`${attempts} · \`kboss daily fight\``);
    const leaderboard = event.leaders.map((entry, index) => `${index + 1}. <@${entry.owner}> · ${entry.contribution}`).join('\n');
    return tell(`${event.remainingHp}/${event.initialHp} HP · ${event.contribution} points · ${attempts} · \`kboss weekly fight\`${leaderboard ? '\n' + leaderboard : ''}`);
  }),
  command(['tournament'], async ctx => {
    const { args, action, tell, t } = ctx;
    if (!featureEnabled('TOURNAMENT')) return tell(t('ပြိုင်ပွဲဆုစနစ်ကို ဖွင့်မထားသေးပါ။', 'Tournaments are disabled pending release.'));
    if (args[0] === 'join') return tell(showOffer(await events.tournamentJoin(action, args[1])));
    const upcoming = events.schedule(new Date());
    const id = args[1] ?? upcoming._id;
    const event = await ZooTournament.findById(id).lean();
    if (args[0] === 'final' && event?.champion) {
      const game = await events.finalImage(id);
      if (game) return showBattle(ctx, { outcome: game.outcome, label: `Champion <@${event.champion}>` });
    }
    return tell(event?.champion ? `Champion <@${event.champion}> · \`ktournament final ${id}\`` :
      `${event?.status ?? 'Scheduled'} · <t:${Math.floor(+upcoming.opensAt / 1000)}:f> · \`ktournament join\``);

  }),
  command(['unique'], async ({ args, action, user, message, tell, t }) => {
    const zoo = stateOf(user);
    const [step, value] = args;
    if (step === 'craft') return tell(showOffer(await unique.craft(action)));
    if (step === 'shards') return tell(`${t('အပိုင်းအစများ', 'Shards')} · ${zoo.shards}/1000`);
    if (step === 'tasks') {
      if (value) return tell(showOffer(await unique.claimTask(action, value)));
      const scores = unique.dailyTasks(zoo, new Date());
      return tell(`Hunt ${scores.hunts}/50 · PvE ${scores.pve}/5 · Boss ${scores.boss ?? 0}/1 · ${scores.awarded}/20 · \`kunique tasks hunts|pve|boss\``);
    }
    if (step === 'event') {
      if (!finalEnabled()) return tell(t('Unique ပွဲ မဖွင့်သေးပါ။', 'Unique events are disabled pending release.'));
      const event = await require('../../utils/zoo/uniqueActivities').eventStatus(user.userId);
      if (!event) return tell(t('ရာသီ မစသေးပါ။', 'Unique season start is pending.'));
      const dates = `<t:${Math.floor(+event.startsAt / 1000)}:f> – <t:${Math.floor(+event.endsAt / 1000)}:f>`;
      return tell(`${dates} · ${event.points}/200 points · ${event.days}/5 days${event.seed ? `\nSeed ${event.seed} · ${event.winners.map(winner => winner.id).join(' · ')}` : ''}`);
    }
    if (step === 'mine') {
      const rows = await UniqueInstance.find({ owner: user.userId }).sort({ _id: 1 }).lean();
      return paginate(message, user, t('ကိုယ်ပိုင် Unique', 'Owned Unique animals'), rows.map(row => `${animalEmoji(message.client, row.speciesId)} ${row._id}${row.serial === 1 ? ' · Genesis' : ''}${row.escrow ? ' 🔒' : ''}`));
    }
    if (step === 'history') {
      const rows = await UniqueHistory.find({ instanceId: value }).sort({ at: -1 }).limit(100).lean();
      return paginate(message, user, t('ပိုင်ဆိုင်မှု မှတ်တမ်း', 'Ownership history'),
        rows.map(row => `${row.at.toISOString().slice(0, 10)} · ${row.from ?? 'Minted'} → ${row.to}`));
    }
    const season = await UniqueSeason.findById(config.unique.season).lean();
    if (step === 'season') return tell(season ? `Season 1 · ${season.startsAt.toISOString()} – ${season.endsAt.toISOString()}` : 'Season 1 · Awaiting explicit start');
    return paginate(message, user, t('Unique ရောင်းလိုအား', 'Unique supply'), catalog.unique.map(animal =>
      `${animalEmoji(message.client, animal.id)} ${animal.name} · ${Object.values(season?.counts?.[animal.id] ?? {}).reduce((a, b) => a + b, 0)}/${animal.supply}`));
  }),
];

function install(registry) {
  for (const entry of replacements) for (const alias of entry.names) {
    requireZoo(registry.get(alias)?.names[0] === entry.names[0], 'zoo-alias-collision');
    registry.set(alias, entry);
  }
  for (const entry of commands) for (const alias of entry.names) {
    requireZoo(!registry.has(alias), 'zoo-alias-collision');
    registry.set(alias, entry);
  }
}

module.exports = { install, commands, replacements, zooPages };
