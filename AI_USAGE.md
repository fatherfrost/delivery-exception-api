# How AI was used

I built this with Claude Code (Claude Opus 5.5). The AI wrote most of the code and tests; I set the direction, approved each step and overruled it where I disagreed. The brief grades judgment, so this file lists those calls.

## Setup

- **[`CLAUDE.md`](CLAUDE.md)** holds the agent's rules: fixed stack, only what the brief asks, ask before adding a dependency, a failing test before every change, no commits without my go-ahead.
- **[`docs/BRIEF.md`](docs/BRIEF.md)** is the brief, word for word, so the agent and the reviewers worked to the same scope.
- **[`DECISIONS.md`](DECISIONS.md)** came before the code and grew with it. Every assumption has its reason.

## My decisions

| Decision | AI's default | Why |
|---|---|---|
| Plan the workflow and the decisions before any code | — | The brief grades judgment, so the decisions had to exist in writing first, not be reverse-engineered from the code. |
| Express 5 | Fastify | I know Express and can defend every line. Fastify gives nothing extra at four endpoints. |
| Joi | Zod | Same reason. The cost, hand-written types, is covered by `Joi.object<T, true>` and the tests. |
| Sequelize on SQLite, Jest | better-sqlite3, Vitest | Tools I use day to day. Sequelize sits behind a repository interface, so moving to Postgres is a dialect change. |
| One slice at a time, each approved before the next | — | Every step stayed small enough to review: health → POST → mock → persistence → idempotency → GET. |
| Hardening and review before the optional real model | Build the real provider next | A correct, reviewed core is worth more than an optional feature. Two independent reviews ran at this point. |
| Cut the stub-service HTTP tests and their interface | Keep them | They duplicated the end-to-end tests and tested a fake. The full suite runs in under a second against real SQLite. |
| Keep the mock provider's negation rules | (Reviewer) cut the mock to about 25 lines | Without them, "no visible damage" is classified as DAMAGE. |
| `routes/` + `middleware/` | `http/` | The usual Express layout, so readers find things where they expect. |
| Name it `mock-provider`, matching the brief | `rules-provider` | The brief asks for a mock provider. A reviewer searches for that word. |
| No real-model provider in v1 | — | It is optional. The interface and the output check make it a drop-in later. |

## What the reviews caught

Each of these was fixed and now has a test:
- **Stuck key:** a database error after classification left the idempotency key blocked forever. Any failure now frees it.
- **Newline in an ID:** a newline in `sku` caused a 502 on every retry. Control characters are now rejected at input.
- **Late config failure:** a bad `CLASSIFY_TIMEOUT_MS` made every request time out. Settings are now checked at startup.
- **Action not matching severity:** "90% short, minor scuffs" got a damage action. The most severe issue now sets category, severity and action together.
- **Logging leak:** error logs could include the condition note. They now hold field names and stacks only.
- **Typecheck gap:** ts-jest doesn't type-check, so `npm run check` runs `tsc` plus the tests.

## How I verified it

The tests check behaviour directly, not structure:
- the provider spy's call count for duplicates
- a race on one key
- a restart against a real database file

I also asked for a live run against the built server; see [`docs/TEST_RESULTS.md`](docs/TEST_RESULTS.md).
