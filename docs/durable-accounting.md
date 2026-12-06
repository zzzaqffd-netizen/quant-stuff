# PostgreSQL durable accounting store

Accounting events and normalized debit/credit journal lines are stored in PostgreSQL. Each command runs in a database transaction; account-scoped PostgreSQL advisory locks serialize concurrent ledger writes across app workers. Unique constraints protect idempotency keys and prevent duplicate settlement records. A failed journal insert or invariant check rolls back the whole transaction.

## Configure a durable database

Use a managed PostgreSQL database with persistent storage, TLS, backups, and point-in-time recovery. Set `DATABASE_URL` in the local environment and the Vercel project's environment settings (Production/Preview as applicable). Use a least-privilege app role and keep the URL secret. Run the schema migration once for each database:

```sh
npm install
npm run migrate
npm test
```

For local development, use a local PostgreSQL instance and a connection string such as `postgresql://quant_user:password@127.0.0.1:5432/quant_stuff`. For deployment, use the provider's pooled or direct connection URL as appropriate; ensure its connection limit supports the configured `PG_POOL_MAX` (default 5 per serverless instance). `DATABASE_URL` missing means accounting endpoints return HTTP 503; no JSON-file fallback silently presents ephemeral storage as durable.

Schema: `db/001_accounting.sql`. The ledger is append-only at the application layer; journal line rows are foreign-keyed to immutable event rows. The API derives balances, positions, tax lots, and cash availability by replaying the account event log. Store backups and migration procedures are operational requirements, not supplied by this application. Existing JSON accounting data is not automatically migrated: import it only after validating and balancing the source events, with a reviewed migration plan.

## Important limitations

This provides database transaction atomicity and multi-worker write serialization, but is not yet a production-certified accounting system. No authentication/authorization layer is included. Add identity-to-account authorization before exposing the API publicly. Apply migrations through a controlled deployment job, monitor backups and restore drills, and have a qualified accountant review the posting policy. PostgreSQL persistence does not add a market settlement calendar, tax jurisdiction, FX, or broker integration.
