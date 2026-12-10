const { AUTH_COMMANDS, sendRules } = require('../../utils/authorization');
module.exports = [{ names: AUTH_COMMANDS, cooldown: 3000, async execute(message, args, user) { return sendRules(message, user); } }];
