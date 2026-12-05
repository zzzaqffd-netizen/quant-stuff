# Quant Stuff — local-first portfolio research prototype

**Important:** this repository is still an evolving prototype, not a finished ledger, tax tool, investment system, or production-ready research platform. There is no broker connection or real execution. Accounting examples are not tax, legal, investment, or accounting advice.

## Run and test

Requires Node.js 20+:

```sh
npm start
npm test
```

The local server listens on `127.0.0.1:3000`. The accounting page is available at `/accounting.html`. Do not deploy personal financial data to Vercel: serverless filesystem storage is ephemeral and this application has no authentication or durable hosted database.

## Accounting preview

`lib/accounting.js` contains fixed-point double-entry postings and FIFO tax-lot projections. `lib/settlement.js` adds a local append-only accounting-event store adapter, cash funding, trade-date buy/sell postings, and explicit settlement events. Buy obligations reserve available cash before settlement; sale proceeds do not become available until settlement is recorded. The dashboard is at `/accounting.html`, and the API is served under `/api/accounting`.

Local endpoints:

- `GET /api/accounting` — balances, positions, tax lots, cash availability, and journal events
- `POST /api/accounting/funding` — seed/fund settled cash with an auditable double-entry journal
- `POST /api/accounting/trades` — post a buy or sell with `trade_date` and `settlement_date`
- `POST /api/accounting/settlements` — settle a due trade using `trade_id`, `idempotency_key`, and `settled_at`

Example buy request:

```json
{
  "type": "buy", "account_id": "brokerage-1", "idempotency_key": "buy-001",
  "instrument_id": "ETF:ABC", "currency": "USD", "quantity": "2",
  "unit_price": "50", "fee": "1", "trade_date": "2025-01-02T10:00:00Z",
  "settlement_date": "2025-01-03T10:00:00Z"
}
```

The API uses a local JSON file with atomic replacement and an in-process request queue, not a multi-process transactional database. It is not safe for concurrent workers, serverless deployment, or production financial records. The simulation/accounting logic still requires independent accountant review, durable storage, authentication, backup/recovery, and jurisdiction-specific tax validation.

## Current limitations

The accounting module implements FIFO only. It does not infer a market settlement calendar, calculate settlement dates, or automatically settle trades; users/API clients must supply and record the actual settlement date. FX, broker reconciliation ingestion, tax-jurisdiction rules, wash sales, corporate actions, and broker-specific conventions remain unimplemented. Historical prices are not bundled or decision-grade.

Successful tests indicate code behavior only, not qualified financial results.
