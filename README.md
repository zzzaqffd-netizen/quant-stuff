# Quant Stuff — local-first portfolio research prototype

**Important:** this repository is still an evolving prototype, not a finished ledger, tax tool, investment system, or production-ready research platform. There is no broker connection or real execution.

## Run and test

Requires Node.js 20+:

```sh
npm start
npm test
```

The local server listens on `127.0.0.1:3000`. Do not deploy personal financial data to Vercel: serverless filesystem storage is ephemeral and this application has no authentication or durable hosted database.

## Current implementation

- Exact 8-decimal fixed-point primitives reject JS floating-point inputs.
- Per-commodity balanced journal validation and event lifecycle primitives (`recorded → validated → posted`, review/reject) with idempotency keys.
- Control profit identity excludes external contributions/withdrawals and refuses incomplete boundary valuations or missing FX.
- Point-in-time observations require known availability no later than decision time.
- TWR subperiod linking is explicitly marked approximate numeric output. XIRR scans a configurable finite log-rate domain, detects multiple candidate roots, and never claims a single candidate proves uniqueness.
- A deliberately narrow Buy-Only fractional-unit simulator records skipped-price reasons and leaves cash unspent.
- Content-addressed run artifact and append-only qualification-history primitives keep calculation completion separate from data qualification and independent acceptance.
- The existing simple HTTP/API scaffold remains; these new engine functions are currently library-level and have direct tests, not all are wired to the dashboard or persisted journal.

## Not yet implemented / not evidence-backed

This does **not** satisfy the full specification. Missing: durable transactional ledger and recovery, account/position/tax-lot projections and reconciliation, trade and settlement model, corporate actions/dividends, complete valuation and FX policy, TWR boundary event sequencing, certified XIRR uniqueness, DCA/HODL/VA/target-weight/rebalancing strategies, market calendars and fees, verified BTC/ETH/ETF and FX history, immutable persisted run management, Monte Carlo survival, composite stress, goal/payment contracts, independent sign-off and export authorization, plus broad acceptance/failure tests. No provider data is bundled; a source and ETF listing must be selected and rights/availability evidence established before historical prices can be presented as decision-grade.

Do not infer that a successful unit test means a financial result is good or qualified. The product remains local-only and cannot initiate trading.
