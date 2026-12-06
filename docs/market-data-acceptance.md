# Market-data acceptance checks

The ingestion acceptance contract is intentionally conservative:

- `effective_at` is when the market observation applies; `available_at` is when the strategy/system could first know it. Both require explicit timezone offsets and are retained in UTC. Backdated availability fails unless an explicit prepublication exception is provided.
- `content_hash`/`observation_id` are deterministic over the normalized observation, provider/license provenance, timestamps, and source references. Exact duplicate content is idempotent; changed price or provenance yields a distinct record.
- Every observation is created as `unqualified_pending_independent_review`, regardless of provider license status. Registration of a provider or a `confirmed` license label does not qualify or approve price data.
- Invalid assets, non-positive values, malformed timestamps, unsupported ingestion methods, and malformed CSV fail closed.

The automated unit acceptance checks are in `test/market-data.test.js`. They exercise normalization and deduplication identity; PostgreSQL persistence/API integration tests still require a configured test database and are not represented as run here.
