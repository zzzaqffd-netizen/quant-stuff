import { decimal, sha256, units, validateBalanced } from './engine.js';
import { buildBuyPosting, buildDividendPosting, buildSellPosting } from './accounting.js';

const SCALE = 100000000n;
const text = (value, field) => {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${field} is required`);
  return value.trim();
};
const amount = (value, field) => units(value, field);
const timestamp = (value, field) => {
  const raw = text(value, field);
  if (!/[zZ]|[+-]\d\d:\d\d$/.test(raw) || !Number.isFinite(Date.parse(raw))) throw new TypeError(`${field} must be an ISO timestamp with timezone`);
  return new Date(raw).toISOString();
};
const keyOf = (lot) => text(lot.lot_id, 'lot_id');

/** Deterministic tax-lot allocation. specific_allocations: [{lot_id, quantity}]. */
export function selectTaxLots(lots, quantityInput, { method = 'FIFO', specific_allocations } = {}) {
  const quantity = amount(quantityInput, 'quantity');
  if (quantity <= 0n) throw new RangeError('quantity must be positive');
  if (!['FIFO', 'LIFO', 'SPECIFIC'].includes(method)) throw new TypeError('lot_method must be FIFO, LIFO, or SPECIFIC');
  const open = lots.filter((lot) => amount(lot.remaining_quantity, 'remaining_quantity') > 0n);
  const byDate = (a, b) => a.acquired_at.localeCompare(b.acquired_at) || keyOf(a).localeCompare(keyOf(b));
  let requests;
  if (method === 'SPECIFIC') {
    if (!Array.isArray(specific_allocations) || !specific_allocations.length) throw new TypeError('specific_allocations are required for SPECIFIC lot selection');
    requests = specific_allocations.map((item) => ({ lot_id: text(item.lot_id, 'lot_id'), quantity: amount(item.quantity, 'allocation quantity') }));
    if (requests.some((item) => item.quantity <= 0n)) throw new RangeError('specific allocation quantities must be positive');
    const ids = new Set();
    for (const request of requests) { if (ids.has(request.lot_id)) throw new Error('specific lot may only be allocated once'); ids.add(request.lot_id); }
    if (requests.reduce((sum, item) => sum + item.quantity, 0n) !== quantity) throw new Error('specific allocations must equal sale quantity');
  } else {
    const candidates = [...open].sort(byDate);
    if (method === 'LIFO') candidates.reverse();
    requests = [];
    let left = quantity;
    for (const lot of candidates) {
      if (left === 0n) break;
      const available = amount(lot.remaining_quantity, 'remaining_quantity');
      const used = available < left ? available : left;
      requests.push({ lot_id: keyOf(lot), quantity: used });
      left -= used;
    }
    if (left > 0n) throw new RangeError(`insufficient position; short by ${decimal(left)}`);
  }
  const byId = new Map(open.map((lot) => [keyOf(lot), lot]));
  return requests.map(({ lot_id, quantity: used }) => {
    const lot = byId.get(lot_id);
    if (!lot) throw new Error(`unknown or closed tax lot ${lot_id}`);
    const available = amount(lot.remaining_quantity, 'remaining_quantity');
    if (used > available) throw new RangeError(`allocation exceeds remaining quantity for lot ${lot_id}`);
    const basis = amount(lot.remaining_basis, 'remaining_basis');
    const allocatedBasis = used === available ? basis : basis * used / available;
    return { lot_id, quantity: decimal(used), cost_basis: decimal(allocatedBasis) };
  });
}

/** Replay buy/sell/split/reinvestment event details into open lots. Split basis is preserved. */
export function projectTaxLots(events) {
  const lots = new Map();
  for (const event of events) {
    if (event.type === 'buy' && event.lot_id) {
      lots.set(event.lot_id, { lot_id: event.lot_id, trade_id: event.id, account_id: event.account_id, instrument_id: event.instrument_id, currency: event.currency, acquired_at: event.acquired_at || event.occurred_at, quantity: event.quantity, cost_basis: event.cost_basis, remaining_quantity: event.quantity, remaining_basis: event.cost_basis });
    } else if (event.type === 'sell') {
      for (const allocation of event.lot_allocations || []) {
        const lot = lots.get(allocation.lot_id);
        if (!lot) throw new Error(`ledger corruption: unknown consumed tax lot ${allocation.lot_id}`);
        const leftQuantity = amount(lot.remaining_quantity) - amount(allocation.quantity);
        const leftBasis = amount(lot.remaining_basis) - amount(allocation.cost_basis);
        if (leftQuantity < 0n || leftBasis < 0n) throw new Error(`ledger corruption: tax lot ${lot.lot_id} over-consumed`);
        lot.remaining_quantity = decimal(leftQuantity);
        lot.remaining_basis = decimal(leftBasis);
      }
    } else if (event.type === 'corporate_action' && event.action === 'split') {
      const numerator = amount(event.ratio_numerator, 'ratio_numerator');
      const denominator = amount(event.ratio_denominator, 'ratio_denominator');
      if (numerator <= 0n || denominator <= 0n) throw new Error('split ratio must be positive');
      for (const lot of lots.values()) {
        if (lot.account_id !== event.account_id || lot.instrument_id !== event.instrument_id || Date.parse(lot.acquired_at) > Date.parse(event.effective_at)) continue;
        lot.remaining_quantity = decimal(amount(lot.remaining_quantity) * numerator / denominator);
        lot.quantity = decimal(amount(lot.quantity) * numerator / denominator);
        // Cost basis is unchanged; per-unit basis adjusts inversely with the share ratio.
      }
    }
  }
  return [...lots.values()].filter((lot) => amount(lot.remaining_quantity) > 0n).sort((a, b) => a.acquired_at.localeCompare(b.acquired_at) || a.lot_id.localeCompare(b.lot_id));
}

/** Append a cash dividend event. Withholding is explicit; net cash is never assumed gross. */
export function postDividend(state, tx) {
  const posting = buildDividendPosting({ ...tx, type: 'dividend' });
  const idempotency_key = text(tx.idempotency_key, 'idempotency_key');
  const fingerprint = sha256({ ...tx, type: 'dividend' });
  const previous = state.events.find((event) => event.account_id === posting.account_id && event.idempotency_key === idempotency_key);
  if (previous) { if (previous.fingerprint !== fingerprint) throw new Error('idempotency key already used with different transaction'); return { state, event: previous, duplicate: true }; }
  const id = sha256(`${posting.account_id}:${idempotency_key}`);
  const event = { ...posting, id, fingerprint, status: 'posted', posted_at: new Date().toISOString() };
  const next = { ...state, events: [...state.events, event] };
  return { state: next, event, duplicate: false };
}

/**
 * Reinvest the net dividend as one atomic posted buy event. This requires the buy's total cost
 * (including fee) to equal gross dividend less withholding exactly; no silent cash top-up occurs.
 */
export function postDividendReinvestment(state, tx) {
  const gross = amount(tx.gross_amount, 'gross_amount');
  const withholding = amount(tx.withholding_tax ?? '0', 'withholding_tax');
  if (withholding < 0n || withholding > gross) throw new RangeError('withholding_tax must be between zero and gross_amount');
  const posting = buildBuyPosting({ ...tx, type: 'buy' });
  const net = gross - withholding;
  if (amount(posting.cost_basis) !== net) throw new Error('reinvestment cost (including fee) must exactly equal net dividend');
  const income = text(tx.income_instrument_id || tx.instrument_id, 'income_instrument_id');
  const idempotency_key = text(tx.idempotency_key, 'idempotency_key');
  const fingerprint = sha256({ ...tx, type: 'dividend_reinvestment' });
  const previous = state.events.find((event) => event.account_id === posting.account_id && event.idempotency_key === idempotency_key);
  if (previous) { if (previous.fingerprint !== fingerprint) throw new Error('idempotency key already used with different transaction'); return { state, event: previous, duplicate: true }; }
  const id = sha256(`${posting.account_id}:${idempotency_key}`);
  const lines = [
    { account: `investment:${posting.account_id}:${posting.instrument_id}`, currency: posting.currency, debit: posting.cost_basis, credit: '0' },
    { account: `withholding_tax_expense:${posting.account_id}`, currency: posting.currency, debit: decimal(withholding), credit: '0' },
    { account: `dividend_income:${posting.account_id}:${income}`, currency: posting.currency, debit: '0', credit: decimal(gross) },
  ];
  validateBalanced({ legs: lines.map((line) => ({ commodity: line.currency, amount: decimal(amount(line.debit) - amount(line.credit)) })) });
  const event = { ...posting, id, idempotency_key, fingerprint, type: 'buy', event_subtype: 'dividend_reinvestment', gross_amount: decimal(gross), withholding_tax: decimal(withholding), net_amount: decimal(net), journal: lines, lot_id: `${id}:lot`, status: 'posted', posted_at: new Date().toISOString() };
  return { state: { ...state, events: [...state.events, event] }, event, duplicate: false };
}

/** Persist split/reverse-split as a distinct auditable event; cash-in-lieu is intentionally separate. */
export function postSplit(state, tx) {
  const account_id = text(tx.account_id, 'account_id');
  const instrument_id = text(tx.instrument_id, 'instrument_id');
  const idempotency_key = text(tx.idempotency_key, 'idempotency_key');
  const effective_at = timestamp(tx.effective_at, 'effective_at');
  const numerator = amount(tx.ratio_numerator, 'ratio_numerator');
  const denominator = amount(tx.ratio_denominator, 'ratio_denominator');
  if (numerator <= 0n || denominator <= 0n) throw new RangeError('split ratio must be positive');
  const fingerprint = sha256({ account_id, instrument_id, idempotency_key, effective_at, ratio_numerator: decimal(numerator), ratio_denominator: decimal(denominator), action: 'split' });
  const previous = state.events.find((event) => event.account_id === account_id && event.idempotency_key === idempotency_key);
  if (previous) { if (previous.fingerprint !== fingerprint) throw new Error('idempotency key already used with different transaction'); return { state, event: previous, duplicate: true }; }
  const id = sha256(`${account_id}:${idempotency_key}`);
  const event = { id, account_id, instrument_id, idempotency_key, fingerprint, type: 'corporate_action', action: 'split', ratio_numerator: decimal(numerator), ratio_denominator: decimal(denominator), effective_at, occurred_at: effective_at, status: 'posted', posted_at: new Date().toISOString(), journal: [{ account: `memo:split:${account_id}:${instrument_id}`, currency: 'USD', debit: '0', credit: '0' }, { account: `memo:split-offset:${account_id}:${instrument_id}`, currency: 'USD', debit: '0', credit: '0' }] };
  return { state: { ...state, events: [...state.events, event] }, event, duplicate: false };
}

export function extendedLotSummary(state) {
  const tax_lots = projectTaxLots(state.events);
  const totals = new Map();
  for (const lot of tax_lots) {
    const key = `${lot.account_id}|${lot.instrument_id}`;
    totals.set(key, (totals.get(key) || 0n) + amount(lot.remaining_quantity));
  }
  const positions = [...totals].map(([key, qty]) => { const [account_id, instrument_id] = key.split('|'); return { account_id, instrument_id, quantity: decimal(qty) }; });
  return { tax_lots, positions };
}

export const lotScale = SCALE;
