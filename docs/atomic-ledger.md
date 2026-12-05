# Atomic ledger API

## Transaction guarantees (local filesystem)

- Every mutating API request executes as a serialized read/modify/write transaction under an exclusive lock file. Competing local processes wait for the lock rather than overwriting each other's updates.
- The complete JSON state is written to a unique same-directory temporary file, fsynced, atomically renamed over the database file, then the directory is fsynced where supported. A thrown validation/error before rename leaves the previous database file unchanged. Temporary files are cleaned on write errors.
- A repeated idempotency key with identical event input returns the same event; conflicting reuse is rejected. A lost HTTP response after a successful rename can safely be retried.
- This is local single-host storage, not a distributed database. Do not rely on Vercel serverless filesystem persistence or its cross-instance locking for financial records.

## Ledger API

Create a balanced event (recorded only):

```json
{
  "scope":"actual",
  "idempotency_key":"deposit-2025-01-01",
  "type":"contribution",
  "occurred_at":"2025-01-01T12:00:00Z",
  "legs":[
    {"account":"cash","commodity":"USD","amount":"1000.00"},
    {"account":"external_capital","commodity":"USD","amount":"-1000.00"}
  ]
}
```

- `POST /api/ledger/events` records the event. Amounts must balance separately for each commodity; cross-currency balancing is rejected.
- `POST /api/ledger/events/:id/validate` appends a validation transition.
- `POST /api/ledger/events/:id/post` posts only validated events.
- `POST /api/ledger/events/:id/reversal` appends a balanced inverse event with required `idempotency_key`, `reason`, and optional `occurred_at`. It never edits/deletes the original. Duplicate reversal is refused.
- `GET /api/ledger/events` lists event history and transition history; optional `?scope=actual|plan|simulation` filters the isolated accounting contours.

A reversal is an audit event, not destructive rollback. The original and its inverse remain visible. `npm test` includes refusal, idempotency, scope isolation, injected-abort, persistence, and concurrent-write tests.

This reduces partial-write and lost-update risks on a local filesystem. It does not claim database-grade guarantees against every hardware/filesystem failure, and it is not suitable for multi-host deployment.
