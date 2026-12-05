import { decimal, sha256, units } from './engine.js';

const SCALE = 100000000n;

function iso(value, field) {
  if (typeof value !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(value)) throw new Error(`${field} must be an ISO timestamp with timezone`);
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new Error(`${field} must be a valid timestamp`);
  return new Date(time).toISOString();
}

function roundHalfEven(numerator, denominator) {
  if (denominator <= 0n) throw new Error('denominator must be positive');
  const sign = numerator < 0n ? -1n : 1n;
  const abs = numerator < 0n ? -numerator : numerator;
  let q = abs / denominator;
  const r = abs % denominator;
  if (r * 2n > denominator || (r * 2n === denominator && q % 2n !== 0n)) q += 1n;
  return sign * q;
}

function amountMap(snapshot) {
  const map = new Map();
  for (const row of snapshot.positions || []) {
    const key = `${row.account_id || ''}|position|${row.instrument_id}`;
    map.set(key, (map.get(key) || 0n) + units(row.quantity, 'quantity'));
  }
  for (const row of snapshot.cash || []) {
    const key = `${row.account_id || ''}|cash|${row.currency.toUpperCase()}`;
    map.set(key, (map.get(key) || 0n) + units(row.amount, 'cash amount'));
  }
  return map;
}

/** Compare two captured snapshots. This is a report only: it never invents or posts a balancing event. */
export function reconcileSnapshots(expected, observed) {
  if (expected.portfolio_id !== observed.portfolio_id) throw new Error('snapshots must belong to the same portfolio');
  if (Date.parse(expected.as_of) > Date.parse(observed.as_of)) throw new Error('expected snapshot cannot be later than observed snapshot');
  const a = amountMap(expected), b = amountMap(observed);
  const keys = [...new Set([...a.keys(), ...b.keys()])].sort();
  const differences = keys.map(key => {
    const [account_id, kind, identifier] = key.split('|');
    const left = a.get(key) || 0n, right = b.get(key) || 0n;
    return { account_id: account_id || null, kind, identifier, expected: decimal(left), observed: decimal(right), difference: decimal(right-left), status: left === right ? 'matched' : 'mismatch' };
  });
  const mismatches = differences.filter(x => x.status === 'mismatch').length;
  return { status: mismatches ? 'discrepancy' : 'matched', expected_snapshot_id: expected.id, observed_snapshot_id: observed.id,
    portfolio_id: expected.portfolio_id, compared_at: new Date().toISOString(), differences,
    note: 'Read-only reconciliation. Differences are not journal entries; investigate and record a separately evidenced correction.' };
}

function eligibleObservation(observations, instrumentId, asOf) {
  const cutoff = Date.parse(asOf);
  return observations.filter(o => o.instrument_id === instrumentId && o.available_at && Date.parse(o.available_at) <= cutoff && Date.parse(o.effective_at) <= cutoff)
    .sort((a,b) => Date.parse(b.effective_at)-Date.parse(a.effective_at) || Date.parse(b.available_at)-Date.parse(a.available_at))[0] || null;
}

function fxObservation(instruments, observations, from, to, asOf) {
  if (from === to) return { rate: '1', observation: null, identity: true };
  const pairs = instruments.filter(i => i.kind === 'fx_pair');
  for (const pair of pairs) {
    const base = pair.identity.base.toUpperCase(), quote = pair.identity.quote.toUpperCase();
    if (base === from && quote === to) {
      const observation = eligibleObservation(observations, pair.id, asOf);
      if (observation) return { rate: observation.value, observation, identity: false };
    }
  }
  return null; // No implicit inversion or triangulation: the FX policy must be explicit.
}

/**
 * Value positions in one reporting currency. Requires point-in-time price and direct FX marks.
 * All products are accumulated as exact BigInt numerators and rounded only once, half-even,
 * to the fixed 8-decimal output scale. Partial coverage is never called a total.
 */
export function valuePositionsInBase({ positions, instruments, observations, as_of, base_currency }) {
  const cutoff = iso(as_of, 'as_of');
  const base = String(base_currency || '').toUpperCase();
  if (!base) throw new Error('base_currency is required');
  if (!Array.isArray(positions) || positions.length === 0) return { status: 'unavailable', coverage: 'unavailable', amount: null, reason: 'no positions supplied', as_of: cutoff, base_currency: base, components: [] };
  let totalNumerator = 0n;
  const components = [];
  for (const position of positions) {
    const instrument = instruments.find(i => i.id === position.instrument_id);
    if (!instrument) { components.push({ instrument_id: position.instrument_id, status: 'unavailable', reason: 'unknown instrument' }); continue; }
    const quote = eligibleObservation(observations, instrument.id, cutoff);
    if (!quote) { components.push({ instrument_id: instrument.id, symbol: instrument.symbol, status: 'unavailable', reason: 'no price known at decision time' }); continue; }
    const quoteCurrency = instrument.currency.toUpperCase();
    if (!String(quote.unit).toUpperCase().startsWith(`${quoteCurrency}/`)) {
      components.push({ instrument_id: instrument.id, symbol: instrument.symbol, status: 'unavailable', reason: 'price unit does not match instrument currency' }); continue;
    }
    const fx = fxObservation(instruments, observations, quoteCurrency, base, cutoff);
    if (!fx) { components.push({ instrument_id: instrument.id, symbol: instrument.symbol, status: 'unavailable', reason: `no direct ${quoteCurrency}/${base} FX observation known at decision time`, price_observation_id: quote.id }); continue; }
    const quantity = units(position.quantity, 'quantity');
    const price = units(quote.value, 'price');
    const rate = units(fx.rate, 'FX rate');
    if (price < 0n || rate <= 0n) throw new Error('price must not be negative and FX rate must be positive');
    const numerator = quantity * price * rate; // output units denominator is SCALE²
    totalNumerator += numerator;
    components.push({ instrument_id: instrument.id, symbol: instrument.symbol, quantity: decimal(quantity), price: quote.value,
      price_currency: quoteCurrency, fx_rate: fx.rate, base_currency: base, value_numerator: numerator.toString(),
      price_observation_id: quote.id, fx_observation_id: fx.observation?.id || null, source_quality: quote.quality || 'unqualified', status: 'valued' });
  }
  const missing = components.filter(x => x.status !== 'valued');
  if (missing.length === components.length) return { status: 'unavailable', coverage: 'unavailable', amount: null, reason: 'no position has complete price and FX marks', as_of: cutoff, base_currency: base, components };
  const denominator = SCALE * SCALE;
  const roundedUnits = roundHalfEven(totalNumerator, denominator);
  const residual = totalNumerator - roundedUnits * denominator;
  return { status: missing.length ? 'partial' : 'complete', coverage: missing.length ? 'partial' : 'complete',
    amount: missing.length ? null : decimal(roundedUnits), amount_is_total: missing.length === 0,
    exact_value_numerator: totalNumerator.toString(), exact_value_denominator: denominator.toString(),
    display_rounding: { mode: 'half_even', scale: 8, residual_numerator: residual.toString(), denominator: denominator.toString() },
    as_of: cutoff, base_currency: base, price_and_fx_availability_policy: 'available_at and effective_at must both be no later than as_of; only direct FX pairs are used', components };
}

function exactProduct(a, b, field) {
  const numerator = units(a, field) * units(b, field);
  if (numerator % SCALE !== 0n) throw new Error(`${field} result is below the supported 8-decimal quantity scale; explicit residual policy required`);
  return numerator / SCALE;
}

/** Build a reviewable, balanced proposal. It is not a posted accounting event. */
export function previewCorporateAction({ action, positions = [] }) {
  if (!action || !['cash_dividend','split','spin_off'].includes(action.type)) throw new Error('action type must be cash_dividend, split, or spin_off');
  const effective_at = iso(action.effective_at, 'effective_at');
  const available_at = action.available_at == null ? null : iso(action.available_at, 'available_at');
  const idempotency_key = String(action.idempotency_key || '').trim();
  if (!idempotency_key) throw new Error('idempotency_key is required');
  const parent = String(action.instrument_id || '').trim();
  if (!parent) throw new Error('instrument_id is required');
  const quantity = positions.filter(p => p.instrument_id === parent).reduce((sum,p)=>sum+units(p.quantity,'position quantity'),0n);
  let proposal;
  if (action.type === 'cash_dividend') {
    const perUnit = units(action.amount_per_unit, 'amount_per_unit');
    if (perUnit < 0n) throw new Error('dividend amount must be non-negative');
    const currency = String(action.currency || '').toUpperCase(); if (!currency) throw new Error('dividend currency is required');
    const entitlement = exactProduct(decimal(quantity), decimal(perUnit), 'dividend entitlement');
    proposal = { legs: [{ account: 'dividend_receivable', commodity: currency, amount: decimal(entitlement) }, { account: 'dividend_income', commodity: currency, amount: decimal(-entitlement) }],
      entitlement: decimal(entitlement), currency, note: 'Accrual proposal only. Payment/settlement is a separate event; reinvestment is not implied.' };
  } else if (action.type === 'split') {
    const numerator = units(action.ratio_numerator, 'ratio_numerator'), denominator = units(action.ratio_denominator, 'ratio_denominator');
    if (numerator <= 0n || denominator <= 0n) throw new Error('split ratio must be positive');
    const scaled = quantity * numerator;
    if (scaled % denominator !== 0n) throw new Error('split creates a fractional quantity below supported precision; no rounding applied');
    const newQuantity = scaled / denominator, delta = newQuantity - quantity;
    proposal = { old_quantity: decimal(quantity), new_quantity: decimal(newQuantity), legs: [
      { account: 'position', commodity: `ASSET:${parent}`, amount: decimal(delta) },
      { account: 'corporate_action_clearing', commodity: `ASSET:${parent}`, amount: decimal(-delta) }
    ], note: 'Quantity-only proposal; no price is adjusted and no market value is asserted.' };
  } else {
    const child = String(action.child_instrument_id || '').trim(); if (!child || child === parent) throw new Error('distinct child_instrument_id required');
    const numerator = units(action.child_units_per_parent, 'child_units_per_parent'); if (numerator < 0n) throw new Error('spin-off ratio must be non-negative');
    const childQuantity = exactProduct(decimal(quantity), decimal(numerator), 'spin-off quantity');
    proposal = { parent_instrument_id: parent, child_instrument_id: child, parent_quantity_unchanged: decimal(quantity), child_quantity: decimal(childQuantity),
      legs: [{ account: 'position', commodity: `ASSET:${child}`, amount: decimal(childQuantity) }, { account: 'corporate_action_clearing', commodity: `ASSET:${child}`, amount: decimal(-childQuantity) }],
      basis_allocation: 'unresolved', note: 'Spin-off allocation proposal only. Parent quantity is unchanged; tax-lot basis allocation requires an explicit policy and evidence.' };
  }
  const artifact = { action: { ...action, effective_at, available_at }, proposal, status: 'requires_review', accounting_posted: false,
    point_in_time_eligible: available_at !== null, reason_if_not_eligible: available_at === null ? 'availability is unknown; cannot support a historical decision' : null };
  return { ...artifact, id: sha256(artifact) };
}

export function createSnapshot({ portfolio_id, kind, as_of, source, positions = [], cash = [], snapshot_key }) {
  if (!portfolio_id) throw new Error('portfolio_id is required');
  if (!['ledger','external'].includes(kind)) throw new Error('kind must be ledger or external');
  if (!snapshot_key) throw new Error('snapshot_key is required');
  const normalized = { portfolio_id, kind, as_of: iso(as_of, 'as_of'), source: String(source || '').trim(), snapshot_key: String(snapshot_key),
    positions: positions.map(p => ({ account_id: p.account_id || null, instrument_id: String(p.instrument_id || ''), quantity: decimal(units(p.quantity, 'quantity')) })).sort((a,b)=>`${a.account_id}|${a.instrument_id}`.localeCompare(`${b.account_id}|${b.instrument_id}`)),
    cash: cash.map(c => ({ account_id: c.account_id || null, currency: String(c.currency || '').toUpperCase(), amount: decimal(units(c.amount, 'cash amount')) })).sort((a,b)=>`${a.account_id}|${a.currency}`.localeCompare(`${b.account_id}|${b.currency}`)) };
  if (!normalized.source) throw new Error('source is required');
  if (normalized.positions.some(p => !p.instrument_id) || normalized.cash.some(c => !c.currency)) throw new Error('every row needs an instrument or currency');
  const id = sha256(normalized);
  return { ...normalized, id };
}
