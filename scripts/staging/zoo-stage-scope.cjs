'use strict';

const dotenv = require('dotenv');
const { Client } = require('discord.js');
const { permitsGuildEvent, stageTarget } = require('./zoo-stage');

const expected = process.env.ZOO_STAGE_GUILD_ID;
stageTarget(process.env.ZOO_STAGE_DB);
if (!/^[0-9]{17,20}$/.test(expected ?? '')) throw new Error('An isolated staging guild is required');
// Never import a workstation or production .env into the staging child.
dotenv.config = () => ({ parsed: {} });
const emit = Client.prototype.emit;
Client.prototype.emit = function emitStaged(event, ...args) {
  if (!permitsGuildEvent(expected, event, args[0])) return false;
  return emit.call(this, event, ...args);
};
