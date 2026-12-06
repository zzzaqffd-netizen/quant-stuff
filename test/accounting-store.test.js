import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';

const canUsePostgres = Boolean(process.env.DATABASE_URL);
const dir = await mkdtemp(path.join(os.tmpdir(), 'quant-accounting-'));
process.env.DATABASE_URL ||= '';
const { handleAccounting } = await import('../lib/accounting-store.js');
let server;
let base;
if (canUsePostgres) {
  server = createServer(handleAccounting);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
}
const post = (route, input) => fetch(base + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
test.after(async () => {
  if (server) { server.close(); await once(server, 'close'); }
  await rm(dir, { recursive: true, force: true });
});

test('PostgreSQL ledger atomically persists funding, trade, settlement, and retry protection', { skip: !canUsePostgres }, async () => {
  const account_id = `db-test-${crypto.randomUUID()}`;
  const funded = await post('/api/accounting/funding', { account_id, idempotency_key: 'fund', currency: 'USD', amount: '1000', occurred_at: '2025-01-01T10:00:00Z' });
  assert.equal(funded.status, 201);
  const tradeInput = { account_id, type: 'buy', idempotency_key: 'buy', instrument_id: 'TEST', currency: 'USD', quantity: '2', unit_price: '100', fee: '1', trade_date: '2025-01-02T10:00:00Z', settlement_date: '2025-01-03T10:00:00Z' };
  const trade = await (await post('/api/accounting/trades', tradeInput)).json();
  assert.equal(trade.summary.cash_availability[0].available_cash, '799');
  const retry = await post('/api/accounting/trades', tradeInput);
  assert.equal(retry.status, 200);
  const settled = await post('/api/accounting/settlements', { trade_id: trade.event.id, idempotency_key: 'settle-buy', settled_at: '2025-01-03T10:00:00Z' });
  assert.equal(settled.status, 201);
  const summary = await (await fetch(`${base}/api/accounting?account_id=${account_id}`)).json();
  assert.equal(summary.cash_availability[0].settled_cash, '799');
  assert.equal(summary.positions[0].quantity, '2');
});
