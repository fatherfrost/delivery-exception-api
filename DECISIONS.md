# Decisions and assumptions

Status: **PROPOSED** means drafted and awaiting the author's call. **AGREED** means settled. Change a line's status once you decide.

## Stack
- **PROPOSED** Express 5: the smallest familiar surface for four endpoints. Async handler errors reach the error middleware without wrappers. Would revisit Nest if the service grew several modules or teams.
- **PROPOSED** Sequelize 6 on SQLite: real persistence with zero setup for the reviewer. A unique index enforces idempotency in the database, not only in code. Sequelize sits behind a repository interface, so moving to Postgres changes only the dialect. v6 because v7 is not stable.
- **PROPOSED** `npm audit` reports a moderate `uuid` advisory through Sequelize 6 (GHSA-w5hq-g745-h8pq). It affects only v3/v5/v6 called with a `buf` argument, which this code never does. Accepted for v1; npm's suggested fix downgrades to Sequelize 3.
- **PROPOSED** `sequelize.sync()` instead of migrations in v1. Migrations come before any shared environment.
- **PROPOSED** Joi 18: familiar, and one schema language for both the request body and the provider's output, because the real model's output is untrusted. Cost: Joi does not infer TypeScript types, so the interfaces are written by hand next to the schemas. `Joi.object<T, true>` makes the compiler flag a schema whose keys drift from its interface. It does not check each field's type, so the tests carry that.
- **PROPOSED** Numbers use `.strict()`, so `"5"` is rejected rather than silently coerced. Strings are still trimmed.

## Input
- **PROPOSED** All seven fields are required. `conditionNote` may be an empty string.
- **PROPOSED** Strings are trimmed. ID fields (`warehouseId`, `shipmentRef`, `sku`) are 1–64 chars, `idempotencyKey` 1–128 chars, `conditionNote` ≤ 1000 chars. The cap bounds storage, model cost and room for prompt injection.
- **PROPOSED** ID fields and `idempotencyKey` may not contain control characters (newlines, tabs…). They are copied into the single-line action, and a newline there would fail output validation on every retry. `conditionNote` is free text and may contain line breaks.
- **PROPOSED** Quantities are integers. `expectedQty` ≥ 1 (a delivery of nothing expected is not an exception). `receivedQty` ≥ 0. Both are ≤ 1,000,000, a sanity limit for one delivery line that also bounds the action text.
- **PROPOSED** Over-delivery (`receivedQty > expectedQty`) is accepted and classified like any other report. It is not a validation error, because the dock still needs to record it.
- **PROPOSED** A report with nothing wrong (exact quantity, no keywords) is stored as OTHER / LOW with a "review the note" action, not rejected. The operator filed it for a reason the rules may not recognise, and losing it is worse than one extra review.
- **PROPOSED** Unknown fields are rejected (400), so typos such as `recievedQty` fail loudly.
- **PROPOSED** `idempotencyKey` is sent in the body, as the brief specifies. An `Idempotency-Key` header is the usual convention and could be added later.

## Classification
- **PROPOSED** Known gap: the input has no dates, so LATE can only be inferred from `conditionNote` wording.
- **PROPOSED** One category per report. When several issues apply, the **most severe** one becomes the category, severity and action, so the three always describe the same problem. A 90%-short delivery with minor scuffs is SHORTAGE / HIGH with an escalation action, not DAMAGE with a quarantine action. Ties go DAMAGE > SHORTAGE > LATE, because damage can block use of the whole delivery.
- **PROPOSED** The mock provider (`mock-rules`) is deterministic. These are its rules:

  | Category | Detected when | Severity |
  |---|---|---|
  | DAMAGE | note mentions damaged, broken, crushed, dented, torn, cracked, punctured, soaked, scuffed, leaking… | HIGH on leak / spill / contamination / hazard / smoke; LOW when every damage clause says minor / cosmetic / slight; else MEDIUM |
  | SHORTAGE | `receivedQty < expectedQty` | HIGH when nothing arrived or ≥ 50% short; MEDIUM when ≥ 10% short; else LOW |
  | LATE | note mentions late, delayed, overdue, behind schedule, missed slot | HIGH on line stop / production impact; LOW when every late clause says minor / slight; else MEDIUM |
  | OTHER | nothing above, including over-delivery and an empty note | LOW |

- **PROPOSED** Severity modifiers are asymmetric on purpose. Escalators (hazard, line stop) count anywhere in the note. "Minor" only lowers the issue in its own clause, so "Minor delay, three cartons smashed" is DAMAGE / MEDIUM. Missing a real problem costs more than an occasional over-escalation.
- **PROPOSED** Keyword matching ignores case and uses word boundaries, so "plate" is not "late" and "undamaged" is not "damaged". "wet" is deliberately not a damage word: "wet weather" is far more common in dock notes than wet goods. A keyword is cancelled by a negator (no, not, without, never, nil, zero…) within the four words before it in the same clause. So "there was no sign of any damage" is not damage, but "No delay, but two boxes crushed" is. Typographic apostrophes (’) are normalised, so "wasn’t" negates. This is deliberately crude, and it is the main reason a real model is worth plugging in behind the same interface.
- **PROPOSED** The action is a template naming the SKU, the shipment and, where relevant, the unit count. It is capped at 240 chars: the longest template with 64-char IDs is 213, and a test pins this.
- **PROPOSED** `receivedQty` is the total received, damaged units included. A damaged-but-complete delivery is DAMAGE, not SHORTAGE.
- **PROPOSED** The record stores which provider (and model, if any) produced the classification.
- **PROPOSED** Provider output is validated whatever the provider. Extra keys a model adds (e.g. `confidence`) are stripped, not fatal. A wrong enum value, an empty action or a multi-line action is a failure (502).

## Idempotency
- **PROPOSED** Keys are global, not per warehouse.
- **PROPOSED** Same key + same body → 200 with the original record. The first request gets 201.
- **PROPOSED** Same key + different body → 409 `IDEMPOTENCY_KEY_REUSED`. "Same body" means the same SHA-256 of the six report fields after validation and trimming, so `" SKU-0001 "` and `"SKU-0001"` are the same request. The hash is built from a fixed-order array, so JSON key order cannot change it.
- **PROPOSED** Concurrent identical requests: before calling the provider, a request inserts a PENDING row that claims the key. A second request that sees PENDING gets 409 `IDEMPOTENCY_IN_PROGRESS` with `Retry-After: 1`, and does not call the provider. A retry after the first one finishes gets the 200 replay.
- **PROPOSED** Any failure after the claim frees the key: the provider throws, times out or returns invalid output (502 `CLASSIFICATION_FAILED`), or storing the result fails (500). The client can then retry with the same key, and nothing is stored. If freeing the key itself fails, that is logged and the original error is still returned.
- **PROPOSED** Freeing the key after a failure means the provider is called again on retry. That is a deliberate reading of the brief: "must not call the provider again" protects a **stored** record, and a failed attempt stored nothing. The cost: a real model that answers just after the timeout is billed twice, and its late answer is discarded. Accepted, because the alternative (keeping a failed key blocked) would turn one network blip into a report that can never be filed.
- **PROPOSED** The provider call has a timeout, `CLASSIFY_TIMEOUT_MS` (default 10s). The provider's `AbortSignal` is aborted when it fires, and the call is also raced against it, so a provider that ignores its signal cannot hang a request.
- **PROPOSED** The provider never sees `idempotencyKey`. It is transport metadata, not part of the report.
- **PROPOSED** Logs never contain report or classification values. Provider failures log the provider name and, for invalid output, the failing field names only. Unexpected errors log the stack, never the error object, because Sequelize errors carry bound SQL parameters that include `conditionNote`.

## Persistence
- **PROPOSED** One table, `delivery_exceptions`: one row per report, with the classification in nullable columns on the same row. Report and classification share a lifecycle in v1, so a second table would only add a join.
- **PROPOSED** A claim stores the full report with `status = PENDING`. `complete()` fills in the classification and flips the row to `COMPLETED` in a single `UPDATE … WHERE status = 'PENDING'`, so a claim can be completed only once and never after release.
- **PROPOSED** `release()` deletes only PENDING rows, so a completed record can never be removed by a late provider error.
- **PROPOSED** GET returns COMPLETED records only. A PENDING claim lasts only as long as one provider call, and showing a record without its classification would break the response shape.
- **PROPOSED** Remaining gap: a PENDING row survives a **process crash** mid-classification, or a failed release. The key then stays blocked (409) until the row is removed by hand. A v2 would add a claim expiry (`created_at` older than the timeout counts as free). Documented rather than built, because v1 is a single process.
- **PROPOSED** The repository stores `requestHash` but does not compute it. Deciding what "same request" means is a business rule, so it lives in the service.
- **PROPOSED** IDs are `crypto.randomUUID()` (v4), generated in the app, not the database, so the id is known before the insert.

## API
- **PROPOSED** `POST /delivery-exceptions` → 201 | 200 (replay) | 400 | 409 | 413 | 415 | 502
- **PROPOSED** `GET /delivery-exceptions/:id` → 200 | 404. IDs are server-generated UUIDs, matched case-insensitively. An id that is not a UUID is a 404, not a 400: it names a record that cannot exist, and the database is not queried. A claim still being classified is also a 404 until it completes.
- **PROPOSED** GET returns exactly the body POST returned, `idempotencyKey` included. The key is the caller's own value, and echoing it lets a client match responses to retries.
- **PROPOSED** `GET /health` → 200 `{ status: "ok", provider, db: "ok" }`, or 503 `{ status: "unavailable", … }` when the database does not answer `SELECT 1`. No credentials needed. The provider is not called by health checks, so a real model costs nothing to monitor.
- **PROPOSED** Errors share one shape: `{ error: { code, message, details? } }`. Validation failures use code `VALIDATION_FAILED` and list every bad field at once in `details: [{ field, message }]`.
- **PROPOSED** A body that is missing, not JSON, or not a JSON object is a 400. Malformed JSON gets its own code, `INVALID_JSON`. Bodies are capped at 16kb (413). An unsupported charset or encoding is 415 `UNSUPPORTED_BODY`.
- **PROPOSED** A 201 includes a `Location` header pointing at the GET URL. A replay returns 200 with the same body.
- **PROPOSED** Routes only validate and translate outcomes to status codes; the idempotency and classification logic sits in the service. The only seams are the two that have, or will have, a second implementation: the provider (mock or real model) and the repository (SQLite now, Postgres later). The service has a single implementation, so it has no interface of its own.
- **PROPOSED** HTTP tests run end to end against in-memory SQLite, with only the provider replaced by a spy. A full run takes about a second, so stubbing the service to avoid the database would buy no speed and would test a fake.

## Configuration
All optional, so the service runs with none set. A malformed value stops startup with a clear error, rather than failing every request later.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port (1–65535) |
| `DATABASE_PATH` | `delivery-exceptions.sqlite` | SQLite file, created on first start |
| `CLASSIFY_TIMEOUT_MS` | `10000` | Provider call timeout (1–120000) |

## Out of scope for v1
Auth, rate limiting, pagination or listing, migrations, metrics, containerisation, and a provider retry policy.
