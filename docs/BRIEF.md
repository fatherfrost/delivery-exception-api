# Brief: Inbound Delivery Exception API

A factory receives exception reports when a supplier delivery is short, damaged, or late. Build v1
of a small backend that accepts a report, classifies it, and stores the result.
You are the Backend Lead delivering this slice from zero. There is no existing codebase.

Flow:
1. Accept a delivery exception.
2. Classify it through a replaceable AI provider you define.
3. Persist the report and the classification.
4. Return the stored record.

The provider returns:
- category: SHORTAGE | DAMAGE | LATE | OTHER
- severity: LOW | MEDIUM | HIGH
- action: one short sentence an operator can act on

A mock provider is required. Deterministic rules are fine. The reviewer must run the service
with no API key. A real model is optional and must use the same interface as the mock.

Idempotency: the same idempotencyKey must return the original record and must not call the
provider again.

Synthetic data only. Document your assumptions.

Stack: your choice. Node.js and TypeScript are preferred for this role. AI coding tools are allowed.
We review your judgment, not how much code a model can emit.

## Build
1. POST a delivery exception (warehouseId, shipmentRef, sku, expectedQty, receivedQty,
   conditionNote, idempotencyKey).
2. Classify via the provider interface.
3. Persist and GET by id.
4. Same idempotencyKey does not call the provider again.
5. Tests: happy path, duplicate key, invalid input (for example a missing sku, or a negative
   quantity).
6. Health check the reviewer can call with no credentials.

## Out of scope
Frontend, mobile, payments, blockchain, message brokers, GraphQL, RAG, vector databases,
auth product, and a live public deployment. A local health check is enough.
