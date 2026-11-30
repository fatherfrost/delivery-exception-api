# Delivery Exception API

v1 backend for inbound delivery exceptions: a factory dock reports a short, damaged or late supplier delivery, and the service classifies it, stores it and returns the stored record.

- **Classification** goes through a replaceable `ClassificationProvider`. The default is a deterministic mock provider (`mock-rules`), so **no API key or configuration is needed**.
- **Idempotency:** the same `idempotencyKey` returns the original record and never calls the provider again, including under concurrent retries.
- **Persistence:** SQLite through Sequelize. A unique index on the key makes the database, not app code, the arbiter.

The key assumptions and trade-offs are summarised below; the full list, each with its reason, is in [`DECISIONS.md`](DECISIONS.md). The AI usage log is in [`AI_USAGE.md`](AI_USAGE.md).

## Install, run, test

Requires Node 22.9 or later (`nvm use` reads `.nvmrc`).

```bash
npm ci
npm test          # in-memory SQLite, no network, no API key
npm run dev       # http://localhost:3000, creates ./delivery-exceptions.sqlite
```

`npm run check` runs the typecheck and the tests together. `npm run build && npm start` runs the compiled build.

Configuration is optional. To override a default, `cp .env.example .env` and edit it; `npm run dev` and `npm start` load `.env` when it exists. A malformed value stops startup with a clear error:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DATABASE_PATH` | `delivery-exceptions.sqlite` | SQLite file, created on first start |
| `CLASSIFY_TIMEOUT_MS` | `10000` | Provider call timeout |

## Try it

```bash
curl localhost:3000/health
# {"status":"ok","provider":"mock-rules","db":"ok"}

curl -i -X POST localhost:3000/delivery-exceptions \
  -H 'Content-Type: application/json' \
  -d '{"warehouseId":"WH-TEST-01","shipmentRef":"SHP-TEST-0001","sku":"SKU-0001",
       "expectedQty":100,"receivedQty":80,"conditionNote":"Pallet arrived short, no visible damage",
       "idempotencyKey":"demo-0001"}'
# 201 Created, Location: /delivery-exceptions/<id>
# "classification":{"category":"SHORTAGE","severity":"MEDIUM",
#   "action":"Raise a shortage claim for 20 missing units of SKU-0001 on SHP-TEST-0001.",
#   "provider":"mock-rules","model":null}

# Same request again → 200 with the identical record; the provider is not called.
# Same key with a different body → 409 IDEMPOTENCY_KEY_REUSED.

curl localhost:3000/delivery-exceptions/<id>
```

All data in this repo is synthetic.

## API

| Method and path | Responses |
|---|---|
| `POST /delivery-exceptions` | **201** created (with `Location`) · **200** replay of the same key and body · **400** `VALIDATION_FAILED` / `INVALID_JSON` · **409** `IDEMPOTENCY_KEY_REUSED` / `IDEMPOTENCY_IN_PROGRESS` · **413** body over 16kb · **415** unsupported charset · **502** `CLASSIFICATION_FAILED` |
| `GET /delivery-exceptions/:id` | **200** record · **404** `NOT_FOUND` |
| `GET /health` | **200** ok · **503** database unavailable |

Request body, with all fields required:

| Field | Rule |
|---|---|
| `warehouseId`, `shipmentRef`, `sku` | string, trimmed, 1–64 chars, no control characters |
| `expectedQty` | integer, 1–1,000,000 |
| `receivedQty` | integer, 0–1,000,000 |
| `conditionNote` | string, trimmed, ≤ 1000 chars, may be empty |
| `idempotencyKey` | string, trimmed, 1–128 chars, no control characters |

Unknown fields are rejected, and numbers sent as strings are rejected rather than coerced. Errors always have the shape `{ "error": { "code", "message", "details?" } }`, and a validation error lists every bad field at once.

## How it works

```
routes (src/routes)    validate the body (src/middleware), map outcomes to status codes
   │
service                hash the report → claim the key → classify → complete
   │          │
provider    repository
(interface) (interface; Sequelize + SQLite)
```

`POST` handling:

1. **Hash** the validated, trimmed report (SHA-256 over a fixed-order array of the six report fields).
2. **Claim** the key by inserting the report as `PENDING`. The unique index on `idempotency_key` picks one winner. Every other request reads the existing row:
   - completed, same hash → **200** replay
   - different hash → **409** reused
   - still pending → **409** in progress, with `Retry-After: 1`
3. **Classify** with a timeout. The provider never sees the idempotency key, and its output is validated against the same Joi schema whatever the provider, because a model's output is untrusted.
4. **Complete** the row with the classification and the provider name. If anything fails after the claim, the claim is deleted and the same key can be retried. A provider that throws, times out or returns invalid output gives **502**. Extra keys in its output are stripped rather than fatal.

### The mock provider

`mock-rules` (`src/providers/mock-provider.ts`) is deterministic:

| Category | Detected when | Severity |
|---|---|---|
| **SHORTAGE** | `receivedQty < expectedQty` | ≥ 50% short or nothing received: HIGH · ≥ 10%: MEDIUM · else LOW |
| **DAMAGE** | the note mentions crushed, broken, torn, leaking… | leak / spill / hazard: HIGH · minor / cosmetic in every damage clause: LOW |
| **LATE** | the note mentions late, delayed, overdue… | line stop / production impact: HIGH |
| **OTHER** | none of the above (incl. over-delivery) | LOW |

- When several apply, the **most severe** one sets category, severity and action together, so the action always addresses what made the report urgent. Ties go DAMAGE > SHORTAGE > LATE.
- A keyword is cancelled by "no / not / without" within four words before it in the same clause: "no visible damage" is not damage.
- The input carries no dates, so **LATE can only be inferred from the note**. That is the main gap in the brief's data model.

## The provider interface

[`src/providers/classification-provider.ts`](src/providers/classification-provider.ts):

```ts
export interface ClassificationProvider {
  readonly name: string;           // stored on every record, e.g. "mock-rules"
  readonly model: string | null;   // model id for a real provider, null for the mock
  classify(report: ExceptionReport, options: { signal: AbortSignal }): Promise<Classification>;
}
// ExceptionReport = the request without idempotencyKey
// Classification  = { category, severity, action }
```

The service owns everything around the call, so a provider only has to classify:
- the timeout and the `AbortSignal`
- validating the output (enums, a single-line action of at most 240 chars; unknown keys are stripped)
- recording `name` and `model` on the record

A real model is a second class implementing this interface. It is chosen in `src/server.ts`, for example by a `PROVIDER` variable. No route, service or test changes.

## Key assumptions and trade-offs

- **LATE comes from the note only.** The input has no dates, so lateness can only be read from `conditionNote`.
- **One category per report.** The most severe issue wins, so category, severity and action describe the same problem.
- **Idempotency keys are global.** Same key + same (trimmed) body replays with 200. Same key + different body is 409. A concurrent duplicate gets 409 "in progress" rather than waiting.
- **A failed attempt stores nothing and frees the key**, so a retry calls the provider again. "Must not call the provider again" is read as protecting a *stored* record. The cost: a slow real model can be billed twice.
- **Reports with nothing wrong are stored** as OTHER / LOW, not rejected. Over-delivery is accepted the same way.
- **Strict input.** Unknown fields, numbers sent as strings, and control characters in IDs are all rejected (400).
- **SQLite + `sequelize.sync()`** keeps setup at zero for a reviewer. Migrations and Postgres come before any shared environment; the repository interface makes that a dialect change.

## Tests

| File | Covers |
|---|---|
| `test/api.test.ts` | Everything over HTTP, end to end through the real service and SQLite. It opens with **the brief's required cases**: happy path, duplicate key (provider called exactly once), invalid input (missing sku, negative quantity), health. Then every validation rule and body error, reused key, provider failure and retry, GET (incl. 404s), and the database going away (503 / 500) |
| `test/delivery-exception-service.test.ts` | concurrent identical requests (one provider call), any failure after the claim releases the key (provider error, invalid output, timeout, failed save), extra provider keys stripped, nothing sensitive logged |
| `test/sequelize-repository.test.ts` | claim / complete / release semantics, the five-way race, survival across a restart on a real file |
| `test/mock-provider.test.ts` | every rule, negation, precedence, output always passes the schema at max-length inputs |
| `test/config.test.ts` | defaults, and malformed settings rejected at startup |

## Known limits and next steps

- **A PENDING claim left behind by a process crash keeps its key blocked** (409) until removed by hand. Ordinary failures (provider or database) free the key. Next step: a claim expiry. Not built because v1 is a single process.
- **A failed attempt frees the key, so a retry calls the provider again.** A real model that answers just after the timeout is billed twice. This is accepted; see `DECISIONS.md` for the reasoning.
- No real-model provider in v1. It is optional in the brief; see the provider interface above.
- No auth, rate limiting or listing endpoint: out of scope for this slice.
- `npm audit` flags a moderate `uuid` advisory through Sequelize 6. It does not apply to how Sequelize uses it; see `DECISIONS.md`.

## AI usage

Built with Claude Code (Claude Opus 5.5). [`AI_USAGE.md`](AI_USAGE.md) logs what I asked, what I kept and what I rejected.
