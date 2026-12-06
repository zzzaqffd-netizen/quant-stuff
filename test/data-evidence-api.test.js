import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';

const dir = await mkdtemp(path.join(os.tmpdir(), 'quant-stuff-evidence-'));
process.env.QUANT_STUFF_DB = path.join(dir, 'store.json');
const { handle } = await import('../api/index.js');
const server = createServer(handle);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
const post = (route, payload) => fetch(base + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
test.after(async () => { server.close(); await once(server, 'close'); await rm(dir, { recursive: true, force: true }); });

test('API registers a BTC market-data instrument and provider evidence', async () => {
  const instrument = await (await post('/api/instruments', { kind: 'crypto_spot', symbol: 'BTCUSD', currency: 'USD', network: 'bitcoin', asset: 'BTC' })).json();
  const evidenceResponse = await post('/api/provider-evidence', { provider: 'Test provider', evidence_reference: 'contract-1', license_status: 'approved', usage_scope: 'market_data', instrument_ids: [instrument.id], checked_at: '2025-01-01T00:00:00Z' });
  assert.equal(evidenceResponse.status, 201);
  const evidence = await evidenceResponse.json();
  assert.equal(evidence.license_status, 'approved');
  assert.equal((await (await fetch(base + '/api/provider-evidence')).json()).length, 1);
});

test('API, CSV, and manual observation endpoints persist provenance and point-in-time fields', async () => {
  const instrument = await (await post('/api/instruments', { kind: 'fx_pair', symbol: 'EURUSD', currency: 'USD', base: 'EUR', quote: 'USD' })).json();
  const body = { instrument_id: instrument.id, value: '1.08', unit: 'USD/EUR', effective_at: '2025-01-01T00:00:00Z', available_at: '2025-01-02T00:00:00Z', source: 'test api', source_version: 'v1' };
  const apiObservation = await (await post('/api/observations', body)).json();
  assert.equal(apiObservation.source_type, 'api');
  const manual = await (await post('/api/observations/manual', { ...body, value: '1.09', source: 'manual check' })).json();
  assert.equal(manual.source_type, 'manual');
  const csv = `instrument_id,value,unit,effective_at,available_at,source,source_version\n${instrument.id},1.10,USD/EUR,2025-01-03T00:00:00Z,2025-01-04T00:00:00Z,csv-provider,v2`;
  const imported = await (await post('/api/observations/csv', { csv })).json();
  assert.equal(imported[0].source_type, 'csv');
  assert.equal((await (await fetch(`${base}/api/observations/as-of?instrument_id=${instrument.id}&decision_at=2025-01-03T12:00:00Z`)).json()).length, 2);
});
