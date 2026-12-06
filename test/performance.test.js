import test from 'node:test';
import assert from 'node:assert/strict';
import { twr, xirr } from '../lib/performance.js';

test('TWR links subperiods and applies signed external flows at the start', () => {
  const result = twr([
    { start: '100', end: '110', flow_at_start: '0' },
    { start: '110', end: '121', flow_at_start: '0' },
  ]);
  assert.equal(result.status, 'approximate_numeric');
  assert.ok(Math.abs(result.value - 0.21) < 1e-12);
  assert.equal(result.data_qualification, 'unqualified');
  assert.match(result.qualification_reasons[0], /Provider and licensing evidence/);
});

test('TWR handles a contribution at the start of a subperiod', () => {
  const result = twr([{ start: '100', end: '220', flow_at_start: '100' }]);
  assert.equal(result.value, 0.1);
});

test('TWR reports missing and invalid boundaries as unavailable', () => {
  assert.equal(twr([]).status, 'unavailable');
  assert.equal(twr([{ start: '100', end: '110' }]).status, 'unavailable');
  assert.equal(twr([{ start: '100', end: '110', flow_at_start: '-100' }]).status, 'unavailable');
  assert.throws(() => twr([{ start: 1.5, end: '2', flow_at_start: '0' }]), /safe integer/);
});

test('XIRR returns one candidate without claiming uniqueness', () => {
  const result = xirr([
    { date: '2020-01-01', amount: '-100' },
    { date: '2020-12-31', amount: '110' },
  ]);
  assert.equal(result.status, 'candidate_not_proven_unique');
  assert.ok(Math.abs(result.value - 0.1) < 0.001);
  assert.equal(result.data_qualification, 'unqualified');
});

test('XIRR detects multiple roots for non-conventional cash flows', () => {
  const result = xirr([
    { date: '2020-01-01', amount: '-100' },
    { date: '2021-01-01', amount: '230' },
    { date: '2022-01-01', amount: '-132' },
  ], { log_rate_min: Math.log(0.01), log_rate_max: Math.log(10), scan_steps: 10000 });
  assert.equal(result.status, 'ambiguous');
  assert.equal(result.candidates.length, 2);
  assert.ok(Math.abs(result.candidates[0] - 0.1) < 0.01);
  assert.ok(Math.abs(result.candidates[1] - 0.2) < 0.01);
});

test('XIRR validates cash flows and search policy', () => {
  assert.equal(xirr([{ date: '2025-01-01', amount: '-1' }]).status, 'unavailable');
  assert.throws(() => xirr([{ date: 'not-a-date', amount: '-1' }, { date: '2025-01-01', amount: '2' }]), /date must be valid/);
  assert.throws(() => xirr([{ date: '2025-01-01', amount: '-1.000000001' }, { date: '2026-01-01', amount: '2' }]), /at most 8 decimal places/);
  assert.throws(() => xirr([{ date: '2025-01-01', amount: '-1' }, { date: '2026-01-01', amount: '2' }], { scan_steps: 0 }), /invalid XIRR search policy/);
});
