ALTER TABLE market_data_observations ADD COLUMN IF NOT EXISTS submitted_by TEXT NOT NULL DEFAULT 'unknown';
CREATE TABLE IF NOT EXISTS market_data_reviews (
  review_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  observation_id TEXT NOT NULL REFERENCES market_data_observations(observation_id) ON DELETE RESTRICT,
  reviewer_id TEXT NOT NULL,
  submitter_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approved','rejected')),
  evidence_ref TEXT NOT NULL,
  notes TEXT,
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (reviewer_id <> submitter_id),
  UNIQUE (observation_id, reviewer_id)
);
CREATE INDEX IF NOT EXISTS market_data_reviews_observation ON market_data_reviews(observation_id, reviewed_at DESC);
INSERT INTO accounting_schema_migrations(version) VALUES (4) ON CONFLICT (version) DO NOTHING;
