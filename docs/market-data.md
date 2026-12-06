# Market data, providers, and licensing provenance

The repository does not bundle historical BTC, ETH, ETF or FX prices, provider credentials, or legal opinions. PostgreSQL-backed ingestion stores normalized snapshots with source references, effective/availability timestamps, content hashes, ingest method, and a copy of provider license metadata. Every imported observation remains `unqualified_pending_independent_review`; a provider's self-reported `confirmed` status is not legal verification.

## Setup and endpoints

Run `npm run migrate` with `DATABASE_URL` set before starting the API.

- `POST /api/market-data/providers` registers provider name/ID, asset coverage, permitted uses, license status (`unknown`, `documented`, `confirmed`, `restricted`, `expired`), evidence reference/URL and optional validity dates/notes. `confirmed` requires evidence but does not mean this application verified it.
- `GET /api/market-data/providers` lists those records.
- `POST /api/market-data/observations` ingests one normalized observation. Set `ingest_method` to `provider_api` for a trusted provider adapter, or `manual` for a manually transcribed snapshot. This endpoint accepts data; it does not fetch arbitrary URLs or store provider secrets.
- `POST /api/market-data/import/csv` accepts `{ "provider_id": "...", "csv": "..." }` with header columns `asset_class,symbol,base_currency,quote_currency,value,effective_at,available_at,source_ref` and optional `source_uri`. Up to 10,000 rows per request.
- `GET /api/market-data/observations?asset_class=BTC&symbol=BTC-USD` retrieves normalized observations (up to 10,000).

Assets are restricted to BTC, ETH, ETF and FX. FX values are quote-currency units per one base-currency unit. All timestamps require explicit timezone. Dates are source effective time and when the system could have known the data; backdated availability is rejected by default. Deduplication is by content hash.

## Licensing checklist (not legal advice)

Before enabling a feed, an operator should retain the signed agreement or authoritative terms and independently verify: internal research vs display/redistribution rights; derived-data and historical storage permissions; asset and venue coverage; personal/non-display use rules; attribution requirements; caching/retention limits; user limits; commercial use; geographic restrictions; audit requirements; and contract start/expiry. Record the evidence reference, review owner/date and scope externally. Do not mark a provider confirmed solely because a form says so. Do not redistribute restricted exchange data without explicit authorization.

Provider-specific live API adapters are intentionally not included until a provider is selected and its credentials, rate limits, license, and permitted endpoint usage are known. `provider_api` is a normalized trusted-adapter ingestion path, not a network fetcher.
