const { AUTH_COMMANDS, sendRules } = require('../../utils/authorization');

module.exports = [{ names: AUTH_COMMANDS, cooldown: 3000, execute: sendRules }];
