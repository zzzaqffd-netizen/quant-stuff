import test from 'node:test';
import assert from 'node:assert/strict';
import { addTradingSessions, compositeStress, isTradingSession, monteCarloSurvival, nextTradingSession, portfolioValueCurve, valuePortfolio, validateMarketCalendar } from '../lib/analytics.js';

const calendar = { venue: 'TEST', timezone: 'America/New_York', source: 'official-calendar-export', rights: 'licensed-for-internal-use', version: '2025-v1', coverage_start: '2025-01-01', coverage_end: '2025-12-31', session_weekdays: [1,2,3,4,5], holidays: ['2025-01-01','2025-01-20'], special_sessions: [] };

test('market calendar requires provenance, validates holidays, and skips weekend and listed closure', () => {
  assert.equal(validateMarketCalendar(calendar), true);
  assert.equal(isTradingSession(calendar, '2025-01-17'), true);
  assert.equal(isTradingSession(calendar, '2025-01-18'), false);
  assert.equal(isTradingSession(calendar, '2025-01-20'), false);
  assert.equal(nextTradingSession(calendar, '2025-01-18'), '2025-01-21');
  assert.equal(addTradingSessions(calendar, '2025-01-17', 1), '2025-01-21');
  assert.throws(() => isTradingSession(calendar, '2026-01-01'), /does not cover/);
  assert.throws(() => validateMarketCalendar({ ...calendar, source: '' }), /source is required/);
});

test('portfolio valuation uses point-in-time price and FX, excludes future availability, and produces curve', () => {
  const prices = [
    { id: 'price-1', instrument_id: 'ABC', value: '10', currency: 'EUR', effective_at: '2025-01-01T16:00:00Z', available_at: '2025-01-01T16:01:00Z' },
    { id: 'late', instrument_id: 'ABC', value: '20', currency: 'EUR', effective_at: '2025-01-02T16:00:00Z', available_at: '2025-01-03T00:00:00Z' },
  ];
  const fx_rates = [{ id: 'fx-1', from_currency: 'EUR', to_currency: 'USD', rate: '1.1', effective_at: '2025-01-01T16:00:00Z', available_at: '2025-01-01T16:01:00Z' }];
  const input = { portfolio_id: 'p', reporting_currency: 'USD', positions: [{ instrument_id: 'ABC', quantity: '2' }], cash: [{ currency: 'USD', amount: '5' }], prices, fx_rates, decision_at: '2025-01-02T23:00:00Z' };
  const value = valuePortfolio(input);
  assert.equal(value.coverage, 'complete');
  assert.equal(value.total_reporting_value, '27');
  const curve = portfolioValueCurve({ ...input, decision_at: undefined }, ['2025-01-01','2025-01-02']);
  assert.deepEqual(curve.points.map((point) => point.value), ['27','27']);
  const incomplete = valuePortfolio({ ...input, fx_rates: [], cash: [], decision_at: '2025-01-02T23:00:00Z' });
  assert.equal(incomplete.coverage, 'incomplete');
  assert.equal(incomplete.total_reporting_value, null);
});

test('Monte Carlo is reproducible and gives zero survival for impossible withdrawals', () => {
  const input = { initial_value: 100, annual_return_mean: 0.05, annual_return_volatility: 0.2, years: 10, trials: 200, annual_withdrawal: 5, seed: 42 };
  assert.deepEqual(monteCarloSurvival(input), monteCarloSurvival(input));
  const impossible = monteCarloSurvival({ initial_value: 10, annual_return_mean: 0, annual_return_volatility: 0, years: 5, trials: 20, annual_withdrawal: 10, seed: 1 });
  assert.equal(impossible.survival_probability, 0);
  assert.throws(() => monteCarloSurvival({ ...input, trials: 0 }), /trials/);
});

test('composite stress composes equity, duration/rate, FX and inflation, and fails closed on missing FX', () => {
  const result = compositeStress({ reporting_currency: 'USD', holdings: [{ instrument_id: 'ETF', asset_class: 'equity', currency: 'EUR', market_value: '1000', duration_years: 0 }, { asset_class: 'bond', currency: 'USD', market_value: '1000', duration_years: 5 }], fx_rates: { EUR: 1.1 }, scenario: { name: 'risk-off', asset_returns: { ETF: -0.3, bond: 0 }, fx_returns: { EUR: -0.1 }, rate_change: 0.02, inflation: 0.1, inflation_years: 2 } });
  assert.equal(result.status, 'scenario_unqualified');
  assert.ok(Math.abs(result.stressed_reporting_value - 1320) < 1e-8);
  assert.ok(result.stressed_real_reporting_value < result.stressed_reporting_value);
  const missing = compositeStress({ reporting_currency: 'USD', holdings: [{ currency: 'EUR', market_value: '10' }], scenario: {} });
  assert.equal(missing.status, 'incomplete');
});
