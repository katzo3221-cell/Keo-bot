'use strict';

function commerceEnvironment(t) {
  const keys = ['ZOO_V2_ENABLED', 'ZOO_V2_TRADING', 'ZOO_V2_FINAL'];
  const prior = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, index) => {
    if (prior[index] === undefined) delete process.env[key];
    else process.env[key] = prior[index];
  }));
  process.env.ZOO_V2_ENABLED = process.env.ZOO_V2_TRADING = '1';
  process.env.ZOO_V2_FINAL = '0';
}

module.exports = { commerceEnvironment };
