# Quant Stuff — local research scaffold

A local-only starting point for portfolio accounting and point-in-time strategy research. It has no broker integration, credential handling, order submission, or personal recommendations. Run it on `127.0.0.1`; its SQLite file stays on the machine.

## Run

```sh
python -m venv .venv
. .venv/bin/activate
pip install -e .
quant-stuff --db ./quant-stuff.sqlite3
```

Open <http://127.0.0.1:8000>. The JSON API is documented by the routes in `src/quant_stuff/server.py`. Example:

```sh
curl -X POST localhost:8000/api/instruments \
  -H 'content-type: application/json' \
  -d '{"kind":"crypto_spot","symbol":"BTC","network":"bitcoin","asset":"BTC","currency":"USD"}'
curl -X POST localhost:8000/api/portfolios \
  -H 'content-type: application/json' \
  -d '{"name":"Research","reporting_currency":"USD"}'
```

Run checks with `python -m unittest discover -s tests`.

## What this first increment implements

- Exact decimal strings in SQLite and Python `Decimal` arithmetic (never binary floats for money/prices).
- Explicit instrument identity fields; duplicate canonical identities are rejected rather than inferred from ticker alone.
- Market observations keep event time (`effective_at`) separate from recorded/available time. A null `available_at` is unknown and is excluded from point-in-time queries.
- Idempotent dated external cash-flow records and a control profit identity when opening/closing valuations and flows are complete.
- Local HTTP interface and JSON endpoints, bound to loopback by default.

## Deliberate limitations (not yet implemented)

This is a foundation, not a completed accounting/research product. In particular there is no trade/lot engine, multi-currency valuation/FX conversion, execution or settlement model, corporate-action handling, strategy simulator, TWR/XIRR solver, stress/Monte Carlo/goal engine, qualification/signature workflow, export authorization, dataset-source connector, or recovery protocol for persisted research runs. The dashboard does not present an incomplete valuation as total portfolio value. Do not use this scaffold for tax, investment, or payment decisions. These missing features must be implemented with their own refusal paths and tests before the corresponding claims are enabled.

No market data are bundled or fetched. The API accepts observations for local testing, but entering an observation does not establish that its source, rights, quality, or historical availability are adequate evidence. No backtest based on manually entered prices should be treated as a verified historical simulation.
