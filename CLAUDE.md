# Delivery Exception API: working rules

The task is in `docs/BRIEF.md`. Decisions and assumptions are in `DECISIONS.md`. Read both before changing code.

## Stack (fixed, do not swap)
Node 22, TypeScript 6 (CommonJS), Express 5, Joi 18, Sequelize 6 on SQLite (`sqlite3`), Jest 30 + ts-jest, supertest.

## Commands
- `npm test`: Jest, in-memory SQLite, no network, no API key
- `npm run typecheck`: `tsc --noEmit`
- `npm run check`: typecheck + tests. Run it before calling a slice done; ts-jest uses `isolatedModules` and does not type-check.
- `npm run dev`: start with tsx watch on :3000
- `npm run build && npm start`: compiled run

## Rules
- Build only what the brief asks for. Nothing from its out-of-scope list, and no auth, Docker, Swagger or a DI container.
- Ask before adding any dependency.
- Every behaviour change starts with a failing test. A test that the provider was not called must assert on a spy's call count.
- Work in thin slices: health → POST + validation → mock provider → persistence → idempotency → GET → optional real provider. Never commit; the author reviews and commits each slice.
- Any new assumption goes into `DECISIONS.md` in the same change, with its reason.
- Layers: routes (`src/routes`, with middleware in `src/middleware`) → service (`src/services`) → `ClassificationProvider` + `DeliveryExceptionRepository` interfaces. Routes only validate and map outcomes to HTTP. Business rules live in the service. Nothing outside `src/persistence` imports Sequelize.
- HTTP behaviour is tested end to end in `test/api.test.ts` against in-memory SQLite. Do not add stubbed-service HTTP tests; only the provider is replaced (with `spyProvider`).
- Use synthetic data only (e.g. `WH-TEST-01`, `SKU-0001`). Never log `conditionNote` or API keys.
- Joi does not infer types. When a schema in `src/domain/schemas.ts` changes, update its interface in the same file. Keep `Joi.object<T, true>` so the compiler catches key drift.
- Validate with `{ abortEarly: false }`, and keep number fields `.strict()` so strings are not coerced.
- Code comments: 1–2 lines, only where something is not obvious.
