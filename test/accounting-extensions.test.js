import test from 'node:test';
import assert from 'node:assert/strict';
import { selectTaxLots, projectTaxLots, postDividend, postDividendReinvestment, postSplit, extendedLotSummary } from '../lib/accounting-extensions.js';

const lots = [
  { lot_id: 'l1', account_id: 'a', instrument_id: 'ABC', currency: 'USD', acquired_at: '2024-01-01T00:00:00Z', quantity: '2', cost_basis: '20', remaining_quantity: '2', remaining_basis: '20' },
  { lot_id: 'l2', account_id: 'a', instrument_id: 'ABC', currency: 'USD', acquired_at: '2024-02-01T00:00:00Z', quantity: '3', cost_basis: '60', remaining_quantity: '3', remaining_basis: '60' },
];

test('FIFO, LIFO, and specific lot selection are deterministic and reject over-allocation', () => {
  assert.deepEqual(selectTaxLots(lots, '3', { method: 'FIFO' }).map((x) => [x.lot_id, x.quantity]), [['l1','2'],['l2','1']]);
  assert.deepEqual(selectTaxLots(lots, '2', { method: 'LIFO' }).map((x) => x.lot_id), ['l2']);
  assert.equal(selectTaxLots(lots, '1', { method: 'SPECIFIC', specific_allocations: [{ lot_id: 'l2', quantity: '1' }] })[0].cost_basis, '20');
  assert.throws(() => selectTaxLots(lots, '2', { method: 'SPECIFIC', specific_allocations: [{ lot_id: 'l1', quantity: '3' }] }), /equal sale quantity|exceeds remaining/);
});

test('cash dividend posts gross income, withholding, and net cash', () => {
  const { state, event } = postDividend({ events: [] }, { account_id: 'a', idempotency_key: 'd1', instrument_id: 'ABC', currency: 'USD', occurred_at: '2025-01-01T00:00:00Z', gross_amount: '10', withholding_tax: '2' });
  assert.equal(event.net_amount, '8');
  assert.equal(event.journal.find((x) => x.account === 'dividend_income:a:ABC').credit, '10');
  assert.equal(state.events.length, 1);
});

test('dividend reinvestment creates a tax lot and requires exact net cash reconciliation', () => {
  const { state, event } = postDividendReinvestment({ events: [] }, { account_id: 'a', idempotency_key: 'drip1', instrument_id: 'ABC', currency: 'USD', occurred_at: '2025-01-02T00:00:00Z', quantity: '1', unit_price: '8', fee: '0', gross_amount: '10', withholding_tax: '2' });
  assert.equal(event.event_subtype, 'dividend_reinvestment');
  assert.equal(projectTaxLots(state.events)[0].remaining_basis, '8');
  assert.throws(() => postDividendReinvestment({ events: [] }, { account_id: 'a', idempotency_key: 'bad', instrument_id: 'ABC', currency: 'USD', occurred_at: '2025-01-02T00:00:00Z', quantity: '1', unit_price: '8', fee: '1', gross_amount: '10', withholding_tax: '2' }), /exactly equal/);
});

test('split action adjusts remaining quantity while preserving total tax basis', () => {
  let state = { events: [{ id: 'buy1', lot_id: 'l1', type: 'buy', account_id: 'a', instrument_id: 'ABC', currency: 'USD', occurred_at: '2024-01-01T00:00:00Z', quantity: '2', cost_basis: '20', journal: [] }] };
  state = postSplit(state, { account_id: 'a', instrument_id: 'ABC', idempotency_key: 'split1', effective_at: '2025-01-01T00:00:00Z', ratio_numerator: '2', ratio_denominator: '1' }).state;
  const summary = extendedLotSummary(state);
  assert.equal(summary.positions[0].quantity, '4');
  assert.equal(summary.tax_lots[0].remaining_basis, '20');
});
