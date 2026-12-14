'use strict';

const { createHash, randomBytes } = require('node:crypto');

function seed() {
  return randomBytes(16).toString('hex');
}

// A versioned, deterministic 32-bit generator with SHA-256-derived seed words.
function generator(value) {
  const digest = createHash('sha256').update(String(value)).digest();
  let [a, b, c, d] = [0, 4, 8, 12].map(offset => digest.readUInt32LE(offset));
  return () => {
    const next = (a + b + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (((c << 21) | (c >>> 11)) + next) | 0;
    return (next >>> 0) / 4294967296;
  };
}

function weighted(weights, rng) {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (!(total > 0)) throw new RangeError('Empty weighted pool');
  let choice = rng() * total;
  for (let i = 0; i < weights.length; i++) {
    choice -= weights[i];
    if (choice < 0) return i;
  }
  throw new RangeError('Random value outside [0, 1)');
}

function pick(values, rng) {
  if (!values.length) throw new RangeError('Empty selection pool');
  return values[Math.floor(rng() * values.length)];
}

const integer = (min, max, rng) => min + Math.floor(rng() * (max - min + 1));

module.exports = { seed, generator, weighted, pick, integer };
