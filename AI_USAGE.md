# AI usage log

## Tool

Claude Code with Claude Opus 5.5. The AI wrote most of the code and tests; I set the direction, approved each step and overruled it where I disagreed. Its standing rules are in [`CLAUDE.md`](CLAUDE.md): fixed stack, only what the brief asks, a failing test before every change, no commits without my go-ahead.

## What I asked

1. Plan the best AI-assisted workflow for the task, and the decisions that needed making, before writing any code.
2. Compare stack options (Express vs Nest vs Fastify, the ORM, the test runner, alternatives to Zod).
3. Scaffold the repo with a decisions draft and the contracts, then build one slice at a time, tests first: health → POST and validation → mock provider → persistence → idempotency → GET. I approved each slice before the next.
4. Write the README, then review the code twice: a line-by-line bug review, and a separate agent that saw only the brief and the repo and graded it as a skeptical hiring reviewer.
5. Fix what the reviews found, check folder naming, write this log, and record a live run against the built server ([`docs/TEST_RESULTS.md`](docs/TEST_RESULTS.md)).

## What I kept

- **The architecture:** routes → service → provider and repository interfaces, with the database's unique index deciding idempotency.
- **The claim-first idempotency flow**, including freeing the key after a failure (trade-off in [`DECISIONS.md`](DECISIONS.md)).
- **The test suite**, which checks behaviour directly: the provider spy's call count for duplicates, a race on one key, a restart against a real database file.
- **Fixes for what the reviews found**, each now with a test:
  - a database error after classification left the key blocked forever
  - a newline in `sku` caused a 502 on every retry
  - a bad `CLASSIFY_TIMEOUT_MS` made every request time out
  - the action didn't address what made a report urgent
  - error logs could include the condition note
  - ts-jest doesn't type-check, hence `npm run check`
- **The mock provider's negation rules**, which a reviewer suggested cutting. Without them, "no visible damage" is classified as DAMAGE.

## What I rejected

| AI proposed | I chose | Why |
|---|---|---|
| Fastify | Express 5 | I know Express and can defend every line. Fastify gives nothing extra at four endpoints. |
| Zod | Joi | Same reason. The cost, hand-written types, is covered by `Joi.object<T, true>` and the tests. |
| better-sqlite3, Vitest | Sequelize on SQLite, Jest | Tools I use day to day. Sequelize sits behind a repository interface, so moving to Postgres is a dialect change. |
| Keep stub-service HTTP tests plus an interface for them | Cut both | They duplicated the end-to-end tests and tested a fake. The full suite runs in under a second against real SQLite. |
| An `http/` folder | `routes/` + `middleware/` | The usual Express layout, so readers find things where they expect. |
| `rules-provider` | `mock-provider` | The brief asks for a mock provider, and a reviewer searches for that word. |
| Build the real-model provider next | Not in v1 | It is optional. The interface and the output check make it a drop-in later. |
