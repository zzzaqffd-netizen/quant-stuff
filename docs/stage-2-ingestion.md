# Stage 2: CSV and manual ingestion

The dashboard now includes a dedicated ingestion workspace with manual market-observation entry, CSV preview/import, external portfolio snapshot capture, and instrument creation. API-provider integrations are intentionally not part of this stage.

## CSV observations

Download `templates/observations.csv` from the UI. Required columns are `instrument_id`, `value`, `unit`, `effective_at`, `source`, `rights`, and `source_version`; `available_at` is optional and may be left blank when availability is unknown. Dates must include a timezone. Values are decimal strings with up to 8 fractional places. The browser previews all rows, verifies instrument IDs and basic field formats, and requires explicit confirmation before posting valid rows to `POST /api/observations`. Rows that fail server validation are reported individually. Repeating a file is safe because observation records are content-addressed/idempotent.

## Manual entries

Manual observations use the same required provenance fields and endpoint as CSV. Use the Instruments tab to create an instrument with its required kind-specific identity, then select it in the observation form. External snapshots are captured through `POST /api/snapshots`; positions and cash are JSON arrays matching the API schema. A snapshot is not a ledger posting and does not create reconciliation adjustments.

## Limitations and safety

- This is a local-first prototype. Vercel serverless filesystem data is ephemeral and the application currently has no authentication. Use synthetic data on hosted deployments; do not upload personal financial data.
- CSV import is sequential rather than atomic. If a request fails partway through, the interface reports each failed line; successful earlier rows remain stored.
- Imported observations remain unqualified by default. Import success is not a statement that values are accurate, licensed, complete, or suitable for a historical decision.
- CSV import currently covers market observations. Snapshot capture is manual in this stage. No external API connectors or broker credentials are supported.
