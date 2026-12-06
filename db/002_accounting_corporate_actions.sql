ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_events_event_type_check;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_events_event_type_check
  CHECK (event_type IN ('buy', 'sell', 'dividend', 'tax', 'cash_funding', 'settlement', 'corporate_action'));
INSERT INTO accounting_schema_migrations(version) VALUES (2) ON CONFLICT (version) DO NOTHING;
