'use strict';

const { channel } = require('node:diagnostics_channel');

module.exports = {
  commandTelemetry: channel('keo.command'),
  renderTelemetry: channel('keo.zoo.render'),
  transactionTelemetry: channel('keo.zoo.transaction'),
};
