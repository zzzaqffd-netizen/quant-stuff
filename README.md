# Quant Stuff — local-first portfolio research prototype

**Important:** this repository is an evolving research prototype, not a finished ledger, tax tool, investment system, or production-ready research platform. There is no broker connection or real execution. Accounting examples and scenario outputs are not tax, legal, investment, or accounting advice.

## Run and test

Requires Node.js 20+:

```sh
npm install
npm start
npm test
```

The local server listens on `127.0.0.1:3000`. Accounting UI is `/accounting.html`. Accounting requires PostgreSQL `DATABASE_URL`; see `docs/durable-accounting.md` for migration and deployment setup.

## Analytics APIs

All analytics inputs are caller-supplied; no provider market data or exchange holiday history is bundled.

- `POST /api/analytics/calendar` — validate source/rights/coverage-backed venue calendar and check sessions
- `POST /api/analytics/valuation` — point-in-time positions/cash valuation with explicit FX policy
- `POST /api/analytics/valuation-curve` — date-by-date nominal marked-value curve
- `POST /api/analytics/monte-carlo-survival` — seeded annual iid scenario survival simulation
- `POST /api/analytics/composite-stress` — combined market, FX, rate-duration, and inflation scenario

See `docs/analytics.md` for request contracts, policy assumptions, and limitations. Results are unqualified until data provenance and independent review are established.
