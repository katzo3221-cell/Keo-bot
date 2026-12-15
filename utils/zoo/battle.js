'use strict';

const { config } = require('../../data/zoo/config');
const { byId } = require('../../data/zoo/catalog');
const { generator } = require('./random');

const VERSION = 2;
const STRATEGIES = ['Balanced', 'Aggressive', 'Defensive', 'Assassin', 'Counter'];
const actives = Object.freeze({
  A1: [1.65], A2: [0.75, 0.75], A3: [0.85], A4: [1.25], A5: [1.10], A6: [0.85],
  A7: [0.70], A8: [1], A9: [1.70], A10: [0.50], A11: [1], A12: [0.45],
});

const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
const living = team => team.filter(unit => unit.hp > 0);
const fraction = unit => unit.hp / unit.maxHp;
const used = (unit, code) => unit.used.has(code);
const passive = (unit, code) => unit.species.passive.code === code;
const buff = (unit, key, round) => unit.effects[key]?.until >= round ? unit.effects[key].value : 0;

function levelBonus(level, ranked = false) {
  const amount = Math.min(0.4, 0.02 * Math.max(0, Math.min(level, 10) - 1) +
    0.01 * Math.max(0, Math.min(level, 20) - 10) +
    0.005 * Math.max(0, Math.min(level, 40) - 20) +
    0.002 * Math.max(0, Math.min(level, 50) - 40));
  return ranked ? amount * 0.5 : amount;
}

function stats(species, level = 1, ranked = false, scale = 1) {
  if (!Number.isSafeInteger(level) || level < 1 || !Number.isFinite(scale) || scale <= 0 || scale > 2) {
    throw new RangeError('Invalid battle level or scale');
  }
  const base = 1 + levelBonus(level, ranked);
  const [crit, acc, eva] = config.roleStats[species.role];
  return { hp: Math.round(species.hp * base * scale), atk: Math.round(species.atk * base * scale),
    def: Math.round(species.def * base * scale), spd: species.spd, crit, acc, eva };
}

function teamPower(ids, level = 1, ranked = false) {
  return ids.reduce((sum, id) => {
    const animal = stats(byId[id], level, ranked);
    return sum + Math.sqrt(animal.hp * (1 + animal.def / 100) * animal.atk) *
      (1 + 0.1 * (animal.spd / 90 - 1));
  }, 0);
}

function team(input, side, ranked) {
  if (!input || !Array.isArray(input.ids) || input.ids.length !== 3 || new Set(input.ids).size !== 3 ||
    input.ids.some(id => typeof id !== 'string' || !Object.hasOwn(byId, id)) ||
    input.ids.filter(id => byId[id].kind === 'unique').length > 1 ||
    !STRATEGIES.includes(input.strategy ?? 'Balanced')) throw new RangeError('Invalid battle team');
  return input.ids.map((id, position) => {
    const species = byId[id];
    const effective = input.effective?.[position] ?? stats(species, input.level, ranked, input.scale);
    if (['hp', 'atk', 'def', 'spd', 'crit', 'acc', 'eva'].some(key => !Number.isFinite(effective[key]) || effective[key] < 0) ||
        effective.hp < 1 || effective.atk < 1) throw new RangeError('Invalid effective battle stats');
    return { side, position, species, ...effective, maxHp: effective.hp, energy: 30, damageEnergyRound: 0,
      shield: species.passive.code === 'U6' ? Math.round(effective.hp * 0.08) : 0,
      effects: {}, used: new Set(), strategy: input.strategy ?? 'Balanced', control: null, protected: false };
  });
}

function heal(unit, amount, healer) {
  if (unit.hp <= 0) return 0;
  const previous = unit.hp;
  unit.hp = Math.min(unit.maxHp, unit.hp + Math.round(amount * (passive(healer, 'P5') ? 1.1 : 1)));
  return unit.hp - previous;
}

function shield(unit, amount) {
  unit.shield = Math.max(unit.shield, Math.round(amount * (passive(unit, 'P5') ? 1.1 : 1)));
}

function applyStatus(unit, type, value, round) {
  if (!unit.hp || ((type === 'stun' || type === 'freeze') && (unit.protected || unit.control))) return false;
  if (passive(unit, 'P8') && !used(unit, 'P8')) {
    unit.used.add('P8');
    return false;
  }
  if (type === 'stun' || type === 'freeze') unit.control = type;
  else if (type === 'poison' || type === 'burn') unit.effects[type] = { value, remaining: 2 };
  else unit.effects[type] = { value, until: round + 1 };
  return true;
}

function resolveThresholds(unit, allies, log) {
  if (unit.hp <= 0 && passive(unit, 'U3') && !used(unit, 'U3')) {
    unit.used.add('U3');
    unit.hp = Math.max(1, Math.round(unit.maxHp * 0.10));
    log('revive', unit);
  }
  if (unit.hp <= 0) return;
  if (fraction(unit) < 0.25) {
    if (passive(unit, 'P7') && !used(unit, 'P7')) {
      unit.used.add('P7');
      heal(unit, unit.maxHp * 0.08, unit);
    }
    if (passive(unit, 'P9')) unit.used.add('P9');
  }
  const rescuer = fraction(unit) <= 0.5 && allies.find(ally =>
    ally !== unit && ally.hp > 0 && passive(ally, 'U2') && !used(ally, 'U2'));
  if (rescuer) {
    rescuer.used.add('U2');
    heal(unit, unit.maxHp * 0.04, rescuer);
  }
}

function damage(unit, points, allies, round, log, direct = true) {
  const absorbed = direct ? Math.min(points, unit.shield) : 0;
  unit.shield -= absorbed;
  const lost = Math.min(unit.hp, points - absorbed);
  unit.hp -= lost;
  if (lost && direct && unit.damageEnergyRound !== round) {
    unit.damageEnergyRound = round;
    unit.energy = Math.min(100, unit.energy + 10);
  }
  resolveThresholds(unit, allies, log);
  return lost;
}

function speed(unit, round) {
  if (round !== 1) return unit.spd;
  const boost = { P4: 0.15, U7: 0.10, U9: 0.08 }[unit.species.passive.code] ?? 0;
  return unit.spd * (1 + boost);
}

function grantAttackBuff(unit, sourcePosition, round) {
  const buffs = unit.effects.attack ??= {};
  buffs[sourcePosition] = { value: 0.15, until: round + 1 };
}

function attackPower(unit, round) {
  const temporary = Object.values(unit.effects.attack ?? {}).reduce((sum, effect) =>
    sum + (effect.until >= round ? effect.value : 0), 0);
  return unit.atk * (1 + clamp(temporary + (used(unit, 'P9') ? 0.10 : 0), 0, 0.4));
}

function hitChance(accuracy, evasion) {
  return clamp(accuracy - Math.min(25, evasion), 70, 100);
}

function damagePoints({ attack, multiplier, defense, randomFactor, criticalFactor, round, boost = 1, reduction = 0 }) {
  return Math.max(1, Math.round(1.9 * attack * multiplier * (100 / (100 + defense)) * randomFactor *
    criticalFactor * (1 + 0.1 * Math.max(0, round - 8)) * boost * (1 - Math.min(0.60, reduction))));
}

function strike(actor, target, multiplier, context, enemies) {
  const { round, rng, log } = context;
  const evasion = target.eva + (passive(target, 'P6') ? 5 : 0);
  const hit = hitChance(actor.acc - buff(actor, 'accuracy', round), evasion);
  if (rng() * 100 >= hit) {
    log('miss', actor, target);
    return { hit: false, lost: 0 };
  }

  const crit = rng() * 100 < Math.min(35, actor.crit) ? 1.5 : 1;
  let attack = attackPower(actor, round);
  if (passive(actor, 'U4') && !used(actor, 'U4')) {
    actor.used.add('U4');
    attack *= 1.08;
  }
  let boost = actor.species.role === 'S' ? 1.10 : 1;
  if (passive(actor, 'P1') && fraction(target) < 0.30) boost *= 1.10;
  if (passive(actor, 'U1') && !used(actor, 'U1')) {
    actor.used.add('U1');
    boost *= 1.08;
  }
  const aura = round === 1 && enemies.some(ally => ally !== target && ally.hp && passive(ally, 'U8')) ? 0.08 : 0;
  const defense = target.def * (1 + aura + buff(target, 'defense', round));
  let reduction = (target.species.role === 'T' ? 0.04 : 0) + (passive(target, 'P3') ? 0.05 : 0);
  if (passive(target, 'U5') && !used(target, 'U5')) {
    target.used.add('U5');
    reduction += 0.10;
  }
  const points = damagePoints({ attack, multiplier, defense, randomFactor: 0.95 + rng() * 0.1,
    criticalFactor: crit, round, boost, reduction });
  const lost = damage(target, points, enemies, round, log);
  if (passive(target, 'U10') && !used(target, 'U10')) {
    target.used.add('U10');
    target.effects.defense = { value: 0.08, until: round + 1 };
  }
  if (passive(actor, 'P2')) heal(actor, lost * 0.08, actor);
  log('hit', actor, target, lost);
  return { hit: true, lost };
}

function targets(actor, enemies, code) {
  const alive = living(enemies);
  if (code === 'A10' || code === 'A12') return alive;
  const back = alive.filter(unit => unit.position > 0);
  const front = alive.find(unit => unit.position === 0);
  const legal = code === 'A9' && back.length ? back : front ? [front] : back;
  if (!legal.length) return [];
  if (['Assassin', 'Aggressive'].includes(actor.strategy)) {
    return [legal.reduce((best, unit) => fraction(unit) < fraction(best) ? unit : best)];
  }
  if (actor.strategy === 'Counter') return [legal.reduce((best, unit) => unit.atk > best.atk ? unit : best)];
  return [legal[0]];
}

function turn(actor, allies, enemies, context) {
  const { round, rng, log } = context;
  if (actor.control) {
    actor.control = null;
    actor.protected = true;
    log('control', actor);
    return;
  }
  actor.protected = false;
  if (actor.boss) {
    const sweep = round % 4 === 0;
    if (sweep) log('boss-sweep', actor);
    for (const target of targets(actor, enemies, sweep ? 'A10' : null)) {
      strike(actor, target, sweep ? 0.5 : 1, context, enemies);
    }
    return;
  }
  const active = actor.species.active.code;
  const partners = living(allies).filter(unit => unit !== actor);
  const weakest = partners.reduce((best, candidate) =>
    !best || fraction(candidate) < fraction(best) ? candidate : best, null);
  const delayHealing = actor.strategy === 'Defensive' && active === 'A6' && (!weakest || fraction(weakest) > 0.85);
  const delayAmbush = actor.strategy === 'Assassin' && active === 'A9' && !enemies.some(unit => unit.hp && unit.position > 0);
  const code = actor.energy === 100 && !delayHealing && !delayAmbush ? active : null;
  if (code) {
    actor.energy -= 100;
    log('active', actor, null, code);
  }
  if (code === 'A3') shield(actor, actor.maxHp * 0.2);
  if (code === 'A6' && weakest) heal(weakest, weakest.maxHp * 0.15, actor);
  if (code === 'A7') {
    const ally = partners.reduce((best, unit) => !best || unit.atk > best.atk ? unit : best, null);
    if (ally) {
      if (context.version === 1) ally.effects.attack = {};
      grantAttackBuff(ally, actor.position, round);
    }
  }
  for (const target of targets(actor, enemies, code)) {
    for (const multiplier of actives[code] ?? [1]) {
      if (!target.hp) break;
      const { hit, lost } = strike(actor, target, multiplier, context, enemies);
      if (!hit) continue;
      if (code === 'A4') heal(actor, lost * 0.25, actor);
      if (code === 'A5') applyStatus(target, 'poison', target.maxHp * 0.02, round);
      if (code === 'A8') applyStatus(target, 'accuracy', 10, round);
      if (code === 'A11' && rng() < 0.35) applyStatus(target, 'stun', 0, round);
      if (code === 'A12') applyStatus(target, 'burn', attackPower(actor, round) * 0.15, round);
    }
  }
  if (!code) actor.energy = Math.min(100, actor.energy + 25);
}

function tick(unit, allies, context) {
  if (!unit.hp) return;
  for (const type of ['poison', 'burn']) {
    const effect = unit.effects[type];
    if (!effect || !unit.hp) continue;
    const lost = damage(unit, Math.round(effect.value), allies, context.round, context.log, false);
    context.log(type, unit, null, lost);
    if (--effect.remaining === 0) delete unit.effects[type];
  }
}

function bossStats(input, period) {
  const members = team(input, 0, false);
  const total = key => members.reduce((sum, member) => sum + member[key], 0);
  const def = period === 'weekly' ? 100 : Math.round(total('def') / 3);
  const attack = total('atk');
  const hp = Math.ceil(period === 'weekly' ? 114 * attack / 10 : 1140 * attack / (100 + def));
  return { hp,
    def, atk: Math.round(total('atk') / 3) * 1.15, spd: 90, acc: 100, eva: 0, crit: 0 };
}

function bossTeam(input) {
  const effective = input.boss;
  if (['hp', 'def', 'atk', 'spd', 'acc', 'eva', 'crit'].some(key => !Number.isFinite(effective[key]) || effective[key] < 0) ||
      effective.hp < 1 || effective.atk < 1) throw new RangeError('Invalid boss stats');
  const species = { id: 'zoo-boss', role: '', passive: { code: '' }, active: { code: '' } };
  return [{ boss: true, side: 1, position: 0, species, ...effective, maxHp: effective.hp,
    energy: 0, damageEnergyRound: 0, effects: {}, used: new Set(), shield: 0, strategy: 'Balanced' }];
}

function simulate(left, right, { seed, ranked = false, trace = false, version = VERSION, damageTotals = false } = {}) {
  if (![1, VERSION].includes(version)) throw new RangeError('Unsupported battle engine version');
  if (typeof seed !== 'string' || !seed.length) throw new RangeError('A battle seed is required');
  const teams = [team(left, 0, ranked), right?.boss ? bossTeam(right) : team(right, 1, ranked)];
  const rng = generator(seed);
  const events = [];
  let rounds = 0;
  const damageBySide = [0, 0];
  const log = trace || damageTotals ? (type, unit, target, value) => {
    if (type === 'hit') damageBySide[unit.side] += value;
    if (type === 'poison' || type === 'burn') damageBySide[1 - unit.side] += value;
    if (trace) events.push({
      round: rounds, type, unit: [unit.side, unit.position], target: target && [target.side, target.position],
      value, hp: unit.hp, energy: unit.energy, shield: unit.shield,
    });
  } : () => {};

  while (rounds < 12 && teams.every(group => group.some(unit => unit.hp > 0))) {
    rounds++;
    const context = { round: rounds, rng, log, version };
    for (const group of teams) for (const unit of group) tick(unit, group, context);
    if (!teams.every(group => group.some(unit => unit.hp > 0))) break;

    const queue = teams.flatMap(living).map(unit => ({ unit, tie: rng(), speed: speed(unit, rounds) }));
    queue.sort((a, b) => b.speed - a.speed || b.tie - a.tie);
    for (const { unit } of queue) {
      const opponents = teams[1 - unit.side];
      if (!opponents.some(target => target.hp > 0)) break;
      if (unit.hp > 0) turn(unit, teams[unit.side], opponents, context);
    }
  }
  const ratios = teams.map(group => group.reduce((sum, unit) => sum + unit.hp, 0) /
    group.reduce((sum, unit) => sum + unit.maxHp, 0));
  const bothLiving = ratios.every(ratio => ratio > 0);
  const difference = ratios[0] - ratios[1];
  const winner = right?.boss ? (ratios[1] === 0 && ratios[0] > 0 ? 0 : 1) : Math.abs(difference) <= (bothLiving ? 0.005 : 0) ? null : difference > 0 ? 0 : 1;
  return {
    version, rounds, winner, ratios, timeout: rounds === 12 && bothLiving,
    teams: teams.map(group => group.map(unit => ({ id: unit.species.id, hp: unit.hp, maxHp: unit.maxHp }))),
    ...(trace ? { events } : {}),
    ...(damageTotals ? { damageBySide } : {}),
  };
}

module.exports = { VERSION, STRATEGIES, levelBonus, stats, teamPower, simulate, bossStats, applyStatus, hitChance, damagePoints, grantAttackBuff, attackPower };
