import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ingestObservation,
  ingestObservationCsv,
  observationsAsOf,
  registerMarketInstrument,
  registerProviderEvidence,
} from '../lib/data-evidence.js';

const store = () => ({ instruments: [], observations: [], provider_evidence: [] });
const mark = (instrument_id, extras = {}) => ({
  instrument_id,
  value: '100.25',
  unit: 'USD/share',
  effective_at: '2025-01-01T00:00:00Z',
  available_at: '2025-01-02T00:00:00Z',
  source: 'Example Market Data',
  source_version: 'v1',
  ...extras,
});

test('registers BTC, ETH, ETF and FX instrument identities deterministically', () => {
  const db = store();
  const btc = registerMarketInstrument(db, { kind: 'crypto_spot', symbol: 'BTCUSD', currency: 'USD', network: 'bitcoin', asset: 'BTC' });
  const eth = registerMarketInstrument(db, { kind: 'crypto_spot', symbol: 'ETHUSD', currency: 'USD', network: 'ethereum', asset: 'ETH' });
  const etf = registerMarketInstrument(db, { kind: 'etf', symbol: 'SPY', currency: 'USD', issuer: 'Example', share_class: 'common', exchange: 'NYSE', listing_currency: 'USD' });
  const fx = registerMarketInstrument(db, { kind: 'fx_pair', symbol: 'EURUSD', currency: 'USD', base: 'EUR', quote: 'USD' });
  assert.equal(registerMarketInstrument(db, { kind: 'crypto_spot', symbol: 'BTCUSD', currency: 'USD', network: 'bitcoin', asset: 'BTC' }).id, btc.id);
  assert.deepEqual([btc.identity.asset, eth.identity.asset, etf.kind, fx.identity.base], ['BTC', 'ETH', 'etf', 'EUR']);
  assert.throws(() => registerMarketInstrument(db, { kind: 'crypto_spot', symbol: 'DOGEUSD', currency: 'USD', network: 'dogecoin', asset: 'DOGE' }), /only BTC and ETH/);
});

test('records scoped provider licensing evidence and qualifies only covered licensed marks', () => {
  const db = store();
  const instrument = registerMarketInstrument(db, { kind: 'crypto_spot', symbol: 'BTCUSD', currency: 'USD', network: 'bitcoin', asset: 'BTC' });
  const evidence = registerProviderEvidence(db, {
    provider: 'Example Data Co', evidence_reference: 'contract:market-data-2025', license_status: 'approved',
    usage_scope: 'market_data', instrument_ids: [instrument.id], checked_at: '2025-01-01T00:00:00Z', expires_at: '2026-01-01T00:00:00Z',
  });
  const observation = ingestObservation(db, mark(instrument.id, { provider_evidence_id: evidence.id }), { source_type: 'api' });
  assert.equal(observation.data_qualification, 'qualified');
  assert.equal(observation.rights, 'licensed-market-data');
  assert.equal(registerProviderEvidence(db, { provider: 'Example Data Co', evidence_reference: 'contract:market-data-2025', license_status: 'approved', usage_scope: 'market_data', instrument_ids: [instrument.id], checked_at: '2025-01-01T00:00:00Z', expires_at: '2026-01-01T00:00:00Z' }).id, evidence.id);
});

test('unknown rights, expired coverage, and manual input remain unqualified', () => {
  const db = store();
  const instrument = registerMarketInstrument(db, { kind: 'etf', symbol: 'SPY', currency: 'USD', issuer: 'Example', share_class: 'common', exchange: 'NYSE', listing_currency: 'USD' });
  const evidence = registerProviderEvidence(db, { provider: 'Provider', evidence_reference: 'terms', license_status: 'unknown', usage_scope: 'market_data', instrument_ids: [instrument.id], checked_at: '2024-01-01T00:00:00Z' });
  assert.equal(ingestObservation(db, mark(instrument.id, { provider_evidence_id: evidence.id }), { source_type: 'api' }).data_qualification, 'unqualified');
  assert.equal(ingestObservation(db, mark(instrument.id), { source_type: 'manual' }).data_qualification, 'unqualified');
  assert.throws(() => ingestObservation(db, mark(instrument.id, { provider_evidence_id: 'missing' }), { source_type: 'api' }), /unknown provider_evidence_id/);
});

test('point-in-time lookup excludes observations before availability and after effective time', () => {
  const db = store();
  const instrument = registerMarketInstrument(db, { kind: 'fx_pair', symbol: 'EURUSD', currency: 'USD', base: 'EUR', quote: 'USD' });
  ingestObservation(db, mark(instrument.id, { available_at: '2025-01-03T00:00:00Z' }), { source_type: 'api' });
  ingestObservation(db, mark(instrument.id, { effective_at: '2025-01-04T00:00:00Z', available_at: '2025-01-04T00:00:00Z' }), { source_type: 'api' });
  assert.equal(observationsAsOf(db.observations, instrument.id, '2025-01-02T12:00:00Z').length, 0);
  assert.equal(observationsAsOf(db.observations, instrument.id, '2025-01-03T12:00:00Z').length, 1);
});

test('CSV ingestion validates the whole batch and supports quoted fields', () => {
  const db = store();
  const instrument = registerMarketInstrument(db, { kind: 'crypto_spot', symbol: 'ETHUSD', currency: 'USD', network: 'ethereum', asset: 'ETH' });
  const csv = `instrument_id,value,unit,effective_at,available_at,source,source_version\n${instrument.id},"123.45",USD/ETH,2025-01-01T00:00:00Z,2025-01-02T00:00:00Z,"Market, Inc.",v1`;
  const imported = ingestObservationCsv(db, csv);
  assert.equal(imported[0].source_type, 'csv');
  assert.equal(imported[0].source, 'Market, Inc.');
  const count = db.observations.length;
  assert.throws(() => ingestObservationCsv(db, `${csv}\n${instrument.id},bad,USD/ETH,not-a-date,2025-01-02T00:00:00Z,Provider,v1`));
  assert.equal(db.observations.length, count);
});

test('API and manual ingestion require point-in-time timestamps and valid decimal text', () => {
  const db = store();
  const instrument = registerMarketInstrument(db, { kind: 'crypto_spot', symbol: 'BTCUSD', currency: 'USD', network: 'bitcoin', asset: 'BTC' });
  assert.equal(ingestObservation(db, mark(instrument.id), { source_type: 'api' }).source_type, 'api');
  assert.throws(() => ingestObservation(db, { ...mark(instrument.id), available_at: null }), /available_at must be an ISO timestamp/);
  assert.throws(() => ingestObservation(db, mark(instrument.id, { value: '1.000000001' })), /at most 8 places/);
});
