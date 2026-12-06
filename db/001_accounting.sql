CREATE TABLE IF NOT EXISTS accounting_schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS accounting_events (
  sequence_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('buy', 'sell', 'dividend', 'tax', 'cash_funding', 'settlement')),
  occurred_at TIMESTAMPTZ NOT NULL,
  trade_id TEXT,
  event_payload JSONB NOT NULL,
  inserted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, idempotency_key),
  CHECK (jsonb_typeof(event_payload) = 'object')
);
CREATE UNIQUE INDEX IF NOT EXISTS accounting_one_settlement_per_trade
  ON accounting_events (trade_id) WHERE event_type = 'settlement';
CREATE INDEX IF NOT EXISTS accounting_events_account_sequence
  ON accounting_events (account_id, sequence_id);
CREATE INDEX IF NOT EXISTS accounting_events_trade_id
  ON accounting_events (trade_id) WHERE trade_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS accounting_journal_lines (
  event_id TEXT NOT NULL REFERENCES accounting_events(event_id) ON DELETE RESTRICT,
  line_number SMALLINT NOT NULL CHECK (line_number > 0),
  account_code TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z][A-Z0-9]{2,11}$'),
  debit NUMERIC(38, 8) NOT NULL CHECK (debit >= 0),
  credit NUMERIC(38, 8) NOT NULL CHECK (credit >= 0),
  PRIMARY KEY (event_id, line_number),
  CHECK (NOT (debit > 0 AND credit > 0)),
  CHECK (debit > 0 OR credit > 0)
);
CREATE INDEX IF NOT EXISTS accounting_journal_account_currency
  ON accounting_journal_lines (account_code, currency);

INSERT INTO accounting_schema_migrations(version) VALUES (1) ON CONFLICT (version) DO NOTHING;
