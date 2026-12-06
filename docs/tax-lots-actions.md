# Tax lots, dividends, and corporate actions

Additional accounting endpoints, backed by the PostgreSQL ledger:

- `GET /api/accounting/lots?account_id=...` — open tax-lot projection and position totals.
- `POST /api/accounting/dividends` — cash dividend posting, gross income / withholding / net cash.
- `POST /api/accounting/reinvestments` — one atomic reinvestment buy/lot; gross less withholding must exactly equal total purchase cost including fees.
- `POST /api/accounting/corporate-actions` — split/reverse split action with exact ratio numerator and denominator; fractional cash-in-lieu must be booked as a separate reviewed transaction.

Example split: `{ "account_id":"brokerage-1", "instrument_id":"ETF:ABC", "idempotency_key":"split-2025", "effective_at":"2025-06-01T00:00:00Z", "ratio_numerator":"2", "ratio_denominator":"1" }`.

`selectTaxLots(lots, quantity, {method:'FIFO'|'LIFO'|'SPECIFIC', specific_allocations})` provides deterministic lot allocations and enforces available units. It is an accounting primitive pending wiring into the selected-sale API; existing trade endpoint continues to use FIFO. Corporate-action projection preserves aggregate lot basis and adjusts shares only; it does not calculate cash-in-lieu, fractional settlement, spinoffs, return of capital, or jurisdictional tax effects. Trade lot selection currently follows trade posting, not settlement. These are prototype features and must be reviewed before using for actual tax reporting.
