# Official server prefix commands

This optional gate runs after a known command is resolved, ahead of database checks, user creation, game locks, command cooldowns and execution. It applies only to the configured guild. It does not change Discord permissions, DMs, other guilds, component interactions or Zoo V2 gates.

| Environment key in the channel map | Phase 1 channel key | Destination | Prefix commands |
| --- | --- | --- | --- |
| hunting | zoo-1 | hunting | kh, khunt |
| collection | zoo-2 | collection | kzoo, kz, kzooid, kcol, kcollection, kdex, kpokedex |
| battle | zoo-3 | battle-arena | kbattle, kb, kteam, kselect |
| marketplace | zoo-5 | marketplace | ksell, ksellall |
| blackjack | games-0 | blackjack | kbj, kblackjack |
| slots | games-1 | slot-machine | ks, kslots |
| quiz | games-2 | quiz | kquiz and all its subcommands |
| commands | games-3 | bot-commands | Other registered commands, including kskm, khelp, kauth and klb |

The sell commands still use the existing game logic. Routing them does not enable trading. The owner-only kunlockgame recovery path remains accessible anywhere. Threads have their own channel IDs, so a thread inside an allowed channel still redirects to the designated channel. The main bot must be able to view and reply in the destination channels. Check that verified members can see those channels too.

## Configuration and rollback

Routing is off by default. Store IDs as strings in private service configuration. Never commit actual IDs or tokens. Obtain IDs from the Phase 1 journal or Discord's Copy Channel ID. Use the guild's own ID for KEO_OFFICIAL_GUILD_ID. Replace every placeholder before enabling.

```dotenv
KEO_OFFICIAL_ROUTING_ENABLED=0
KEO_OFFICIAL_GUILD_ID=GUILD_ID
KEO_OFFICIAL_CHANNELS_JSON={"hunting":"ID1","collection":"ID2","battle":"ID3","marketplace":"ID4","blackjack":"ID5","slots":"ID6","quiz":"ID7","commands":"ID8"}
KEO_OFFICIAL_DEFAULT_COMMAND_POLICY=commands
```

Run `node --check index.js` and `node --test test/channelRouting.test.js test/skm*.test.js` on Node 24. In a test instance, verify each destination, then try a wrong channel followed immediately by the correct one. Verify help, authorization, threads and another guild before rollout. A failed redirect reply must still stop the command. The notification limit is one per user per five seconds, independent of game cooldowns.

Only enable with KEO_OFFICIAL_ROUTING_ENABLED=1 after approval. Use policy allow if unlisted commands may run anywhere. With an invalid or missing guild ID, routing remains inactive. With a valid guild ID and malformed map or policy, ordinary commands in that guild pause until fixed. Only syntax and uniqueness are validated at startup. Check actual channel ownership before rollout. To roll back, set the flag to 0 and restart the instance. Changes to these settings take effect on startup.
