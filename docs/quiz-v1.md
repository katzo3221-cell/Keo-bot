# Keo Quiz V1 — staging notes

## Commands
- Kquiz [category] [difficulty]: free solo, 30-second persistent start-to-start cooldown, max 30,000 free solo coins/day.
- Kquiz tournament: free 10 stages, once per Myanmar day; rewards 500 to 50,000, cash-out between stages; wrong answer or decision timeout forfeits the pending reward only.
- Kquiz @user <bet>: five questions; virtual coins only; minimum 100; both individual limits and balances checked; draw/no common question/cancellation does not transfer coins; winning transfer is transactional.
- Kquiz daily: five questions, one attempt/day, 2,000 coins per correct answer upon completion.
- Kquiz event: server manager or bot owner; 30s lobby, 2–10 players, ten questions, unlimited sequential events per day, one active event per server in the single bot process, 50k/25k/10k prizes; ties split occupied prize positions.
- Kquiz categories, stats, top, help; Khelp quiz.

## Architecture
37 original bilingual starter items + 240 initial non-math expansion items + 480 additional bilingual non-math items + 49 retained lazily generated arithmetic exercises (806 stable IDs total: 50 math and 756 non-math). Math has ten local items per difficulty including the original curated question. Retained IDs and persisted seen history are unchanged. Online math questions are excluded. Questions have a shared ID across their two language renderings. Each of the 24 non-math categories has 20 additional questions beyond the preceding 326-item release (four per difficulty), for 31–32 local questions per category. Some options remain in English where appropriate; interface localization is partial. Online non-math questions use Open Trivia DB in English with a 100-item shared cache, at least six seconds between batch requests, four-second timeout, local fallback, and attribution (CC BY-SA 4.0, https://opentdb.com/api_config.php). Exact normalized question identity is checked across sources; arbitrary paraphrases of the same fact cannot be guaranteed to deduplicate. Seen IDs are reserved before display; if a round is interrupted the question stays consumed to avoid repeats. History is persisted separately from user docs. Six concurrent rounds maximum, one active game lock per user. Server event guild lock releases after completion, cancellation or error; existing historical event-day gate records are ignored, not deleted. Each completed event can award up to 85,000 virtual coins; removing the daily gate increases possible issuance. Reward/settlement records are permanent; no production DB migration or test writes were performed while preparing this branch.

## Testing
Run: node --test test/quiz.test.js
Run syntax checks: node --check commands/quiz/quiz.js; node --check utils/quizStore.js; node --check utils/quizBank.js
During authoring, isolated mocked command tests exercised solo, cooldown, tournament cash-out/loss/all 10 stages, daily, PvP, and server event; mocked transaction tests exercised duplicate reservation/rollback, midnight reset, reward cap, duplicate settlement, balance conservation and banned-player rollback. These are not live Discord/Mongo tests.

Before merging: test against a disposable replica-set MongoDB database and separate Discord bot/test guild. Verify buttons, authorization, timeout, concurrent joins, cancellation, reward persistence after restart, user isolation, actual API HTTP handling, and Render RAM/CPU during concurrent sessions. Verify that production MongoDB has permissions to create the four new collections/indexes and supports transactions. Review reward economics and add curated questions before treating this as the full 25k bank. Do not use production user balances for testing.

## Second review hardening
Quiz indexes initialize lazily on the first quiz data command; failure disables that request rather than preventing the existing bot from logging in. Concurrent initialization shares one promise and can retry. Varied arithmetic distractors remove the always-smallest-answer pattern. Exhausting unseen questions in a tournament pays the last cleared stage instead of treating exhaustion as a wrong answer. Uninvited users receive a private rejection. Live integration remains a release gate.

Server quiz results are posted directly to the channel after settlement, without replying to the original command. Quiz reply delivery falls back to a channel message only for unknown-message/reference errors. No reward retry is added.
