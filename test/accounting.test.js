import test from 'node:test';
import assert from 'node:assert/strict';
import { postAccountingTransaction, projectAccounting, reconcilePositions, reconcileTaxLots } from '../lib/accounting.js';

const at = (day) => `2025-01-${String(day).padStart(2, '0')}T16:00:00Z`;
const post = (state, tx) => postAccountingTransaction(state, { account_id: 'brokerage-1', occurred_at: at(1), ...tx });

test('buy posts balanced entries and creates position and tax lot including fee in basis', () => {
  const { state, event } = post({ events: [] }, { type: 'buy', idempotency_key: 'buy-1', instrument_id: 'ETF:ABC', currency: 'USD', quantity: '2', unit_price: '50', fee: '1' });
  assert.equal(event.status, 'posted');
  assert.deepEqual(event.journal.map((line) => [line.account, line.debit, line.credit]), [
    ['investment:brokerage-1:ETF:ABC', '101', '0'], ['cash:brokerage-1', '0', '101'],
  ]);
  const projection = projectAccounting(state);
  assert.deepEqual(projection.positions, [{ account_id: 'brokerage-1', instrument_id: 'ETF:ABC', quantity: '2' }]);
  assert.equal(projection.tax_lots[0].remaining_basis, '101');
  assert.equal(projection.account_balances.find((x) => x.account === 'cash:brokerage-1').balance, '-101');
});

test('sell consumes FIFO basis and books fee and realized gain; insufficient units abort', () => {
  let state = { events: [] };
  state = post(state, { type: 'buy', idempotency_key: 'buy-1', instrument_id: 'BTC', currency: 'USD', quantity: '1', unit_price: '100', fee: '2' }).state;
  state = post(state, { type: 'buy', idempotency_key: 'buy-2', instrument_id: 'BTC', currency: 'USD', quantity: '1', unit_price: '120', fee: '0' }).state;
  const { state: sold, event } = post(state, { type: 'sell', idempotency_key: 'sell-1', instrument_id: 'BTC', currency: 'USD', quantity: '1.5', unit_price: '150', fee: '3' });
  assert.deepEqual(event.lot_allocations.map((x) => [x.quantity, x.cost_basis]), [['1', '102'], ['0.5', '60']]);
  assert.equal(event.realized_gain, '60');
  assert.equal(projectAccounting(sold).positions[0].quantity, '0.5');
  assert.equal(projectAccounting(sold).tax_lots[0].remaining_quantity, '0.5');
  assert.equal(projectAccounting(sold).tax_lots[0].remaining_basis, '60');
  assert.throws(() => post(sold, { type: 'sell', idempotency_key: 'too-much', instrument_id: 'BTC', currency: 'USD', quantity: '1', unit_price: '150' }), /insufficient position/);
});

test('dividend and tax accrual/payment are balanced and report proper cash/tax balances', () => {
  let state = { events: [] };
  state = post(state, { type: 'dividend', idempotency_key: 'div-1', instrument_id: 'ETF:ABC', currency: 'USD', gross_amount: '10', withholding_tax: '2' }).state;
  state = post(state, { type: 'tax', idempotency_key: 'tax-accrual', action: 'accrual', tax_type: 'income', currency: 'USD', amount: '3' }).state;
  state = post(state, { type: 'tax', idempotency_key: 'tax-paid', action: 'payment', tax_type: 'income', currency: 'USD', amount: '1' }).state;
  const result = projectAccounting(state);
  assert.equal(result.account_balances.find((x) => x.account === 'cash:brokerage-1').balance, '7');
  assert.equal(result.account_balances.find((x) => x.account === 'tax_payable:brokerage-1:income').balance, '-2');
  assert.deepEqual(state.events.map((event) => event.journal.reduce((sum, line) => sum + Number(line.debit) - Number(line.credit), 0)), [0, 0, 0]);
});

test('idempotency accepts exact retry and rejects conflicting replay', () => {
  const tx = { type: 'buy', idempotency_key: 'same', account_id: 'brokerage-1', occurred_at: at(1), instrument_id: 'ABC', currency: 'USD', quantity: '1', unit_price: '10' };
  const first = postAccountingTransaction({ events: [] }, tx);
  const retry = postAccountingTransaction(first.state, tx);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.state.events.length, 1);
  assert.throws(() => postAccountingTransaction(first.state, { ...tx, quantity: '2' }), /different transaction/);
});

test('position and tax-lot reconciliation reports drift and accepts an exact snapshot', () => {
  const state = post({ events: [] }, { type: 'buy', idempotency_key: 'buy-1', instrument_id: 'ABC', currency: 'USD', quantity: '2', unit_price: '20' }).state;
  const projection = projectAccounting(state);
  assert.equal(reconcilePositions(state, projection.positions).status, 'reconciled');
  assert.equal(reconcileTaxLots(state, projection.tax_lots).status, 'reconciled');
  assert.equal(reconcilePositions(state, [{ ...projection.positions[0], quantity: '1' }]).status, 'mismatch');
  assert.equal(reconcileTaxLots(state, []).differences.length, 1);
});

test('invalid transactions and unbalanced money never enter the journal', () => {
  assert.throws(() => post({ events: [] }, { type: 'buy', idempotency_key: 'bad', instrument_id: 'ABC', currency: 'USD', quantity: '1', unit_price: '10', fee: '-1' }), /non-negative/);
  assert.throws(() => post({ events: [] }, { type: 'dividend', idempotency_key: 'bad-div', instrument_id: 'ABC', currency: 'USD', gross_amount: '1', withholding_tax: '2' }), /cannot exceed/);
  assert.throws(() => post({ events: [] }, { type: 'tax', idempotency_key: 'bad-tax', action: 'payment', tax_type: 'income', currency: 'USD', amount: '1' }), /debit and credit totals do not balance|unbalanced/);
});
