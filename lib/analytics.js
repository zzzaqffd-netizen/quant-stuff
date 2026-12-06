import { decimal, units } from './engine.js';

const SCALE = 100000000n;
const text = (value, field) => {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${field} is required`);
  return value.trim();
};
const validDate = (value, field = 'date') => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) throw new TypeError(`${field} must be a real YYYY-MM-DD date`);
  return value;
};
const validTimestamp = (value, field) => {
  const raw = text(value, field);
  if (!/[zZ]|[+-]\d\d:\d\d$/.test(raw) || !Number.isFinite(Date.parse(raw))) throw new TypeError(`${field} must be an ISO timestamp with timezone`);
  return Date.parse(raw);
};
const currency = (value, field = 'currency') => {
  const code = text(value, field).toUpperCase();
  if (!/^[A-Z][A-Z0-9]{2,11}$/.test(code)) throw new TypeError(`${field} must be a currency code`);
  return code;
};
const mul = (a, b) => a * b / SCALE;
const unitText = (value, field) => decimal(units(value, field));

/** Validate an explicit, source-attributed exchange calendar. No universal holiday assumptions are embedded. */
export function validateMarketCalendar(calendar) {
  if (!calendar || typeof calendar !== 'object') throw new TypeError('calendar is required');
  text(calendar.venue, 'venue');
  text(calendar.timezone, 'timezone');
  text(calendar.source, 'source');
  text(calendar.rights, 'rights');
  text(calendar.version, 'version');
  const start = validDate(calendar.coverage_start, 'coverage_start');
  const end = validDate(calendar.coverage_end, 'coverage_end');
  if (start > end) throw new RangeError('calendar coverage_start must not follow coverage_end');
  if (!Array.isArray(calendar.session_weekdays) || !calendar.session_weekdays.length || calendar.session_weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) throw new TypeError('session_weekdays must contain weekday numbers 0 (Sunday) through 6 (Saturday)');
  if (new Set(calendar.session_weekdays).size !== calendar.session_weekdays.length) throw new TypeError('session_weekdays cannot contain duplicates');
  if (!Array.isArray(calendar.holidays) || !Array.isArray(calendar.special_sessions || [])) throw new TypeError('holidays and special_sessions must be arrays');
  for (const date of calendar.holidays) validDate(typeof date === 'string' ? date : date?.date, 'holiday date');
  for (const date of calendar.special_sessions || []) validDate(typeof date === 'string' ? date : date?.date, 'special session date');
  return true;
}
function calendarDate(calendar, value) {
  validateMarketCalendar(calendar);
  const date = validDate(value);
  if (date < calendar.coverage_start || date > calendar.coverage_end) throw new RangeError(`calendar does not cover ${date}`);
  return date;
}
/** True only when the supplied exchange-specific calendar says there is a session. */
export function isTradingSession(calendar, value) {
  const date = calendarDate(calendar, value);
  const special = (calendar.special_sessions || []).some((entry) => (typeof entry === 'string' ? entry : entry.date) === date);
  if (special) return true;
  if (calendar.holidays.some((entry) => (typeof entry === 'string' ? entry : entry.date) === date)) return false;
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return calendar.session_weekdays.includes(weekday);
}
export function nextTradingSession(calendar, value, { inclusive = true } = {}) {
  let date = calendarDate(calendar, value);
  if (!inclusive) date = addDate(date, 1);
  while (date <= calendar.coverage_end) {
    if (isTradingSession(calendar, date)) return date;
    date = addDate(date, 1);
  }
  throw new RangeError('no trading session remains within calendar coverage');
}
function addDate(date, days) {
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}
export function addTradingSessions(calendar, value, count) {
  if (!Number.isInteger(count) || count < 0) throw new RangeError('session count must be a non-negative integer');
  let current = calendarDate(calendar, value);
  if (count === 0) return isTradingSession(calendar, current) ? current : nextTradingSession(calendar, current);
  for (let remaining = count; remaining > 0; remaining -= 1) current = nextTradingSession(calendar, addDate(current, 1));
  return current;
}

function pointInTime(rows, decisionAt, effectiveField = 'effective_at') {
  const cutoff = validTimestamp(decisionAt, 'decision_at');
  return rows.filter((row) => row.available_at && row[effectiveField] && validTimestamp(row.available_at, 'available_at') <= cutoff && validTimestamp(row[effectiveField], effectiveField) <= cutoff)
    .sort((a, b) => Date.parse(b[effectiveField]) - Date.parse(a[effectiveField]) || Date.parse(b.available_at) - Date.parse(a.available_at));
}
function fxRate(fxRates, from, to, decisionAt) {
  if (from === to) return { rate: SCALE, observation: null };
  const eligible = pointInTime(fxRates, decisionAt).filter((row) => (row.from_currency === from && row.to_currency === to) || (row.from_currency === to && row.to_currency === from));
  const row = eligible[0];
  if (!row) return null;
  const raw = units(row.rate, 'FX rate');
  if (raw <= 0n) return null;
  const direct = row.from_currency === from;
  return { rate: direct ? raw : SCALE * SCALE / raw, observation: row };
}

/** Full point-in-time mark-to-market for positions and cash; missing/stale marks make total unavailable. */
export function valuePortfolio({ portfolio_id, reporting_currency, positions = [], cash = [], prices = [], fx_rates = [], instruments = [], decision_at }) {
  const target = currency(reporting_currency, 'reporting_currency');
  validTimestamp(decision_at, 'decision_at');
  const instrumentMap = new Map(instruments.map((item) => [item.id || item.instrument_id, item]));
  const rows = [];
  const missing = [];
  for (const position of positions) {
    const instrument_id = text(position.instrument_id, 'instrument_id');
    const quantity = units(position.quantity, 'quantity');
    if (quantity < 0n) throw new RangeError('short positions are not supported by this valuation policy');
    const price = pointInTime(prices.filter((row) => row.instrument_id === instrument_id), decision_at)[0];
    if (!price) { missing.push({ type: 'position', instrument_id, reason: 'no admissible point-in-time price' }); continue; }
    const code = currency(price.currency || instrumentMap.get(instrument_id)?.currency, 'price currency');
    const priceValue = units(price.value, 'price');
    if (priceValue < 0n) throw new RangeError('price cannot be negative');
    const local = mul(quantity, priceValue);
    const conversion = fxRate(fx_rates, code, target, decision_at);
    if (!conversion) { missing.push({ type: 'position', instrument_id, currency: code, reason: `no admissible ${code}/${target} FX rate` }); continue; }
    rows.push({ type: 'position', instrument_id, quantity: decimal(quantity), currency: code, local_value: decimal(local), reporting_value: decimal(mul(local, conversion.rate)), price_observation_id: price.id || null, fx_observation_id: conversion.observation?.id || null });
  }
  for (const item of cash) {
    const code = currency(item.currency, 'cash currency');
    const local = units(item.amount, 'cash amount');
    const conversion = fxRate(fx_rates, code, target, decision_at);
    if (!conversion) { missing.push({ type: 'cash', currency: code, reason: `no admissible ${code}/${target} FX rate` }); continue; }
    rows.push({ type: 'cash', currency: code, local_value: decimal(local), reporting_value: decimal(mul(local, conversion.rate)), fx_observation_id: conversion.observation?.id || null });
  }
  const complete = missing.length === 0;
  const total = complete ? rows.reduce((sum, row) => sum + units(row.reporting_value), 0n) : null;
  return { portfolio_id: portfolio_id ?? null, decision_at, reporting_currency: target, coverage: complete ? 'complete' : 'incomplete', total_reporting_value: total === null ? null : decimal(total), components: rows, missing, policy: 'point-in-time effective and available timestamps; direct or inverse FX only; no carry-forward beyond supplied eligible observations' };
}

/** Valuation curve; each date is a separately qualified point-in-time snapshot. */
export function portfolioValueCurve(input, dates) {
  if (!Array.isArray(dates) || !dates.length) throw new TypeError('dates must be a non-empty array');
  const ordered = dates.map((date) => validDate(date)).sort();
  if (new Set(ordered).size !== ordered.length) throw new Error('valuation dates must be unique');
  const points = ordered.map((date) => valuePortfolio({ ...input, decision_at: `${date}T23:59:59.999Z` }));
  return { portfolio_id: input.portfolio_id ?? null, reporting_currency: currency(input.reporting_currency, 'reporting_currency'), coverage: points.every((point) => point.coverage === 'complete') ? 'complete' : 'incomplete', points: points.map((point) => ({ date: point.decision_at.slice(0, 10), coverage: point.coverage, value: point.total_reporting_value, missing: point.missing })) };
}

function seededRandom(seed) {
  let state = Number(seed) >>> 0;
  if (!state) state = 0x6d2b79f5;
  return () => { state = (state + 0x6d2b79f5) >>> 0; let x = state; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
}
function percentile(sorted, fraction) {
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * fraction;
  const low = Math.floor(index); const high = Math.ceil(index);
  return sorted[low] + (sorted[high] - sorted[low]) * (index - low);
}
/** Annual iid normal-return Monte Carlo. Scenario analysis only, not a forecast or survival guarantee. */
export function monteCarloSurvival({ initial_value, annual_return_mean, annual_return_volatility, years, trials = 10000, annual_contribution = 0, annual_withdrawal = 0, withdrawal_inflation = 0, seed = 1 }) {
  const initial = Number(initial_value); const mean = Number(annual_return_mean); const volatility = Number(annual_return_volatility);
  const contribution = Number(annual_contribution); const withdrawal = Number(annual_withdrawal); const inflation = Number(withdrawal_inflation);
  if (![initial, mean, volatility, contribution, withdrawal, inflation].every(Number.isFinite) || initial <= 0 || volatility < 0 || contribution < 0 || withdrawal < 0 || inflation <= -1) throw new RangeError('invalid Monte Carlo inputs');
  if (!Number.isInteger(years) || years < 1 || years > 100 || !Number.isInteger(trials) || trials < 1 || trials > 100000) throw new RangeError('years must be 1..100 and trials must be 1..100000');
  if (!Number.isSafeInteger(seed)) throw new TypeError('seed must be a safe integer');
  const random = seededRandom(seed);
  const endings = []; let survivors = 0;
  for (let trial = 0; trial < trials; trial += 1) {
    let balance = initial; let survived = true; let spareNormal = null;
    for (let year = 1; year <= years; year += 1) {
      balance += contribution;
      const spending = withdrawal * (1 + inflation) ** (year - 1);
      if (spending >= balance && spending > 0) { balance = 0; survived = false; break; }
      balance -= spending;
      let normal;
      if (spareNormal !== null) { normal = spareNormal; spareNormal = null; }
      else {
        const u1 = Math.max(random(), Number.MIN_VALUE); const u2 = random();
        const radius = Math.sqrt(-2 * Math.log(u1));
        normal = radius * Math.cos(2 * Math.PI * u2); spareNormal = radius * Math.sin(2 * Math.PI * u2);
      }
      balance *= Math.max(0, 1 + mean + volatility * normal);
      if (!Number.isFinite(balance)) throw new RangeError('Monte Carlo path overflow');
      if (balance <= 0) { balance = 0; survived = false; break; }
    }
    endings.push(balance); if (survived) survivors += 1;
  }
  endings.sort((a, b) => a - b);
  return { status: 'scenario_unqualified', methodology: 'annual iid normal arithmetic returns; contribution then inflation-adjusted withdrawal then return; no fees, taxes, correlations, or regime changes', seed, trials, years, survival_probability: survivors / trials, ending_value_percentiles: { p05: percentile(endings, 0.05), p50: percentile(endings, 0.5), p95: percentile(endings, 0.95) }, assumptions: { initial_value: initial, annual_return_mean: mean, annual_return_volatility: volatility, annual_contribution: contribution, annual_withdrawal: withdrawal, withdrawal_inflation: inflation } };
}

/** Combined market, FX, rate-duration and inflation stress on explicitly supplied holdings. */
export function compositeStress({ holdings, reporting_currency, fx_rates = {}, scenario }) {
  if (!Array.isArray(holdings) || !holdings.length) throw new TypeError('holdings must be a non-empty array');
  const target = currency(reporting_currency, 'reporting_currency');
  if (!scenario || typeof scenario !== 'object') throw new TypeError('scenario is required');
  const assetShocks = scenario.asset_returns || {};
  const fxShocks = scenario.fx_returns || {};
  const rateChange = Number(scenario.rate_change ?? 0);
  const inflation = Number(scenario.inflation ?? 0);
  const inflationYears = Number(scenario.inflation_years ?? 1);
  if (![rateChange, inflation, inflationYears].every(Number.isFinite) || inflation <= -1 || inflationYears < 0) throw new RangeError('invalid rate/inflation stress inputs');
  const components = [];
  let total = 0; let complete = true;
  for (const holding of holdings) {
    const code = currency(holding.currency);
    const localValue = Number(holding.market_value);
    if (!Number.isFinite(localValue) || localValue < 0) throw new RangeError('market_value must be finite and non-negative');
    const conversion = code === target ? 1 : Number(fxRates[code]);
    if (!Number.isFinite(conversion) || conversion <= 0) { complete = false; components.push({ instrument_id: holding.instrument_id ?? null, currency: code, coverage: 'missing_fx', stressed_reporting_value: null }); continue; }
    const key = holding.instrument_id || holding.asset_class;
    const marketReturn = holding.type === 'cash' ? 0 : Number(assetShocks[key] ?? assetShocks[holding.asset_class] ?? 0);
    const duration = Number(holding.duration_years ?? 0);
    if (![marketReturn, duration].every(Number.isFinite) || duration < 0) throw new RangeError('asset shocks and duration must be finite; duration cannot be negative');
    const rateReturn = holding.type === 'cash' ? 0 : -duration * rateChange;
    const fxReturn = code === target ? 0 : Number(fxShocks[code] ?? 0);
    if (!Number.isFinite(fxReturn) || marketReturn < -1 || fxReturn < -1 || rateReturn < -1) throw new RangeError('stress return multipliers cannot be below -100%');
    const stressed = localValue * Math.max(0, 1 + marketReturn + rateReturn) * conversion * (1 + fxReturn);
    total += stressed;
    components.push({ instrument_id: holding.instrument_id ?? null, asset_class: holding.asset_class ?? null, currency: code, base_reporting_value: localValue * conversion, market_return: marketReturn, rate_duration_return: rateReturn, fx_return: fxReturn, stressed_reporting_value: stressed });
  }
  const realTotal = complete ? total / (1 + inflation) ** inflationYears : null;
  return { status: complete ? 'scenario_unqualified' : 'incomplete', reporting_currency: target, scenario: { name: scenario.name || 'unnamed', rate_change: rateChange, inflation, inflation_years: inflationYears, asset_returns: assetShocks, fx_returns: fxShocks }, base_reporting_value: complete ? components.reduce((sum, row) => sum + row.base_reporting_value, 0) : null, stressed_reporting_value: complete ? total : null, stressed_real_reporting_value: realTotal, nominal_loss: complete ? components.reduce((sum, row) => sum + row.base_reporting_value, 0) - total : null, components, methodology: 'additive market plus linear duration rate shock, multiplied by FX shock; inflation deflates the resulting nominal total; no convexity, correlations, liquidity, tax, or volatility repricing' };
}
