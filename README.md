# Quant Stuff — Node.js local research prototype

Node.js conversion of the initial local-first scaffold. It has no broker integration, credential handling, order submission, or personal recommendations.

## Run locally

Requires Node.js 20+ (no npm dependencies):

```sh
npm start
```

Open <http://127.0.0.1:3000>. Persistent JSON data is stored in `data/store.json` (keep this file private and back it up). Run tests using `npm test`.

## Vercel

The Node function in `api/index.js` resolves the previous `PYTHON_ENTRYPOINT_NOT_FOUND` build failure. Push the commit and redeploy. Vercel serverless function storage is ephemeral and not suitable for durable portfolio data; use the Vercel deployment only as a disposable demo, and never enter private financial data there.

## API

- `GET /api/health`
- `GET /api/instruments`, `POST /api/instruments`
- `POST /api/observations`
- `GET /api/observations/as-of?instrument_id=…&decision_at=…`
- `GET /api/portfolios`, `POST /api/portfolios`
- `POST /api/flows`
- `POST /api/valuations`

Example instrument:

```sh
curl -X POST localhost:3000/api/instruments -H 'content-type: application/json' \
  -d '{"kind":"crypto_spot","symbol":"BTC","network":"bitcoin","asset":"BTC","currency":"USD"}'
```

## Implemented subset and limitations

The prototype validates explicit instrument identities, stores market event time separately from availability time, excludes observations with unknown availability from as-of reads, handles idempotent dated external-flow requests, and uses decimal strings rather than binary floating point for stored financial values.

This is not the full requested accounting and research system. It does not yet implement postings and tax lots, FX conversion, trades or settlement, corporate actions, portfolio valuation from positions, TWR/XIRR, strategies, backtesting, Monte Carlo, stress or goal analysis, durable immutable run artifacts, data-source qualification, independent approval, or controlled export. No market data are bundled or fetched. Do not treat manual observations as evidence of historical availability. These capabilities must not be presented as complete until implemented and tested.

The original Python files remain in the repository as a historical scaffold; Vercel is routed to the Node.js function. No real trading can be initiated.
