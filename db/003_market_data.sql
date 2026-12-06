CREATE TABLE IF NOT EXISTS market_data_providers (
  provider_id TEXT PRIMARY KEY,
  provider_name TEXT NOT NULL,
  license_status TEXT NOT NULL CHECK (license_status IN ('unknown','documented','confirmed','restricted','expired')),
  license_evidence TEXT,
  permitted_uses TEXT[] NOT NULL CHECK (cardinality(permitted_uses) > 0),
  asset_classes TEXT[] NOT NULL CHECK (cardinality(asset_classes) > 0),
  license_valid_from TIMESTAMPTZ,
  license_valid_until TIMESTAMPTZ,
  license_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (license_status <> 'confirmed' OR license_evidence IS NOT NULL),
  CHECK (license_valid_until IS NULL OR license_valid_from IS NULL OR license_valid_until >= license_valid_from)
);
CREATE TABLE IF NOT EXISTS market_data_observations (
  observation_id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL REFERENCES market_data_providers(provider_id) ON DELETE RESTRICT,
  asset_class TEXT NOT NULL CHECK (asset_class IN ('BTC','ETH','ETF','FX')),
  symbol TEXT NOT NULL,
  base_currency TEXT NOT NULL,
  quote_currency TEXT NOT NULL,
  value NUMERIC(38,8) NOT NULL CHECK (value > 0),
  unit TEXT NOT NULL,
  effective_at TIMESTAMPTZ NOT NULL,
  available_at TIMESTAMPTZ NOT NULL,
  source_ref TEXT NOT NULL,
  source_uri TEXT,
  ingest_method TEXT NOT NULL CHECK (ingest_method IN ('provider_api','csv','manual')),
  license_status TEXT NOT NULL,
  license_evidence TEXT,
  permitted_uses TEXT[] NOT NULL,
  qualification TEXT NOT NULL CHECK (qualification='unqualified_pending_independent_review'),
  content_hash TEXT NOT NULL,
  inserted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS market_data_observations_lookup ON market_data_observations(asset_class,symbol,effective_at DESC,available_at);
CREATE INDEX IF NOT EXISTS market_data_observations_provider ON market_data_observations(provider_id,effective_at DESC);
INSERT INTO accounting_schema_migrations(version) VALUES (3) ON CONFLICT (version) DO NOTHING;
