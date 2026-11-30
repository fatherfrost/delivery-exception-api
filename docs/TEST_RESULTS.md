# Test results

Run on 2026-11-30, Node 22.22.3, commit `f704354`, with no API key and no environment variables.

## Automated tests: 101 passed, 0 failed (0.9s)

| File | Tests | What it proves |
|---|---|---|
| `test/api.test.ts` | 32 / 32 | The whole app over HTTP, with real SQLite. Includes the brief's required cases: happy path, duplicate key, invalid input, health. |
| `test/mock-provider.test.ts` | 35 / 35 | Every classification rule, negation, tie-breaks, and that output is always valid |
| `test/delivery-exception-service.test.ts` | 14 / 14 | Idempotency under concurrency, plus provider failure, timeout and invalid output, each freeing the key |
| `test/sequelize-repository.test.ts` | 13 / 13 | Claim, complete and release; a five-way race on one key; data survives a restart |
| `test/config.test.ts` | 7 / 7 | Defaults, and bad settings rejected at startup |

The tests can check what a live run can't: a spy counts provider calls (exactly **1** across duplicate requests), three identical requests race and still call the provider once, a failing or hanging provider frees the key, and a record survives a restart.

## Live run against the built server

`npm run build && npm start`, then 16 requests in order:

| # | Request | Status | Result |
|---|---|---|---|
| 1 | `GET /health` | 200 | `{"status":"ok","provider":"mock-rules","db":"ok"}` |
| 2 | POST 80 of 100 received, "Pallet arrived short, no visible damage", key `demo-001` | **201** | SHORTAGE / MEDIUM: *Raise a shortage claim for 20 missing units of SKU-0001 on SHP-DEMO-0001.* |
| 3 | Same request again | **200** | Identical record: same `id`, same `createdAt` |
| 4 | Same key, `receivedQty` 10 | **409** | `IDEMPOTENCY_KEY_REUSED` |
| 5 | `GET` the `Location` URL from #2 | **200** | Identical record |
| 6 | `GET` an unknown id | **404** | `NOT_FOUND` |
| 7 | POST missing `sku`, `receivedQty: -5` | **400** | `VALIDATION_FAILED`, both fields listed |
| 8 | POST `sku` with a newline | **400** | `VALIDATION_FAILED` on `sku` |
| 9 | POST malformed JSON | **400** | `INVALID_JSON` |
| 10 | "One drum leaking onto the pallet" | 201 | DAMAGE / **HIGH**: *Isolate … as a possible hazard and contact the supplier before further handling.* |
| 11 | "Minor scuffs on outer packaging" | 201 | DAMAGE / **LOW**: *Quarantine the damaged … units … and photograph them for a supplier claim.* |
| 12 | "Truck arrived 3 hours late, line stopped" | 201 | LATE / **HIGH**: *Log the late arrival … and confirm … stock cover.* |
| 13 | 10 of 100 received, "Minor scuffs" | 201 | SHORTAGE / **HIGH**: *Escalate the 90-unit shortfall … to procurement and check stock cover.* The shortage is the most severe issue, so it wins over the minor damage. |
| 14 | "Checked, no visible damage" | 201 | OTHER / LOW: the negated keyword is ignored |
| 15 | 120 of 100 received | 201 | OTHER / LOW: *Hold the 20 extra units … until the supplier confirms the over-delivery.* |
| 16 | Full quantity, empty note | 201 | OTHER / LOW: *Review the note … and reclassify the report if it describes a real exception.* |

### The stored record from #2

```json
{
  "id": "d2d306cf-67ea-420f-bfc4-a20cdec417d6",
  "idempotencyKey": "demo-001",
  "warehouseId": "WH-TEST-01",
  "shipmentRef": "SHP-DEMO-0001",
  "sku": "SKU-0001",
  "expectedQty": 100,
  "receivedQty": 80,
  "conditionNote": "Pallet arrived short, no visible damage",
  "classification": {
    "category": "SHORTAGE",
    "severity": "MEDIUM",
    "action": "Raise a shortage claim for 20 missing units of SKU-0001 on SHP-DEMO-0001.",
    "provider": "mock-rules",
    "model": null
  },
  "createdAt": "2026-11-30T16:18:50.805Z"
}
```

### The validation error from #7

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Request body is invalid",
    "details": [
      { "field": "sku", "message": "sku is required" },
      { "field": "receivedQty", "message": "receivedQty must be greater than or equal to 0" }
    ]
  }
}
```

## Reproduce

```bash
npm ci
npm run check     # typecheck + all tests
npm run dev       # then try the curl examples in README.md
```

All data above is synthetic.
