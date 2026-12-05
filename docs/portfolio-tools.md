# Portfolio tools added

New endpoints in addition to the basic API:

- `POST /api/snapshots` saves an immutable, idempotent snapshot with `kind: "ledger"` or `"external"`; provide `portfolio_id`, `as_of`, `source`, `snapshot_key`, `positions` (`instrument_id`, exact `quantity`) and/or `cash` (`currency`, exact `amount`). This is manual statement/snapshot import; there is no broker connection or credential ingestion.
- `GET /api/snapshots` lists saved snapshots.
- `POST /api/reconciliations` with `expected_snapshot_id` and `observed_snapshot_id` returns per-account/per-commodity differences. It is read-only and never invents a correcting posting.
- `POST /api/valuations/base` with `portfolio_id`, `as_of`, `base_currency` and `positions` values them from stored observations. A direct FX pair and price must both have `available_at` and `effective_at` no later than the valuation time. FX inversion/triangulation is deliberately not inferred. Partial coverage returns no total amount. Output includes exact integer numerator/denominator and final half-even rounding residual.
- `POST /api/corporate-actions/preview` previews `cash_dividend`, `split` or `spin_off`; `POST /api/corporate-actions` records the same immutable proposal with idempotency. These are reviewable, unposted proposals. Dividend accrual is distinct from payment/reinvestment; split quantities are not rounded; spin-off basis allocation remains explicitly unresolved. No action silently mutates positions or claims to post to an accounting ledger.

Examples are available in `test/portfolio-tools.test.js`. These are useful primitives, not a complete broker reconciliation, tax-lot system, corporate-action ledger, or source-qualified valuation service. Financial data imported on a hosted serverless filesystem is not durable; use a private local deployment.
