import { decimal, sha256, units, validateBalanced } from './engine.js';

const SCALE = 100000000n;

function requiredText(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${field} is required`);
  return value.trim();
}
function positive(value, field, { allowZero = false } = {}) {
  const amount = units(value, field);
  if (allowZero ? amount < 0n : amount <= 0n) throw new RangeError(`${field} must be ${allowZero ? 'non-negative' : 'positive'}`);
  return amount;
}
function currency(value) {
  const result = requiredText(value, 'currency').toUpperCase();
  if (!/^[A-Z][A-Z0-9]{2,11}$/.test(result)) throw new TypeError('currency must be a valid commodity code');
  return result;
}
function timestamp(value) {
  const text = requiredText(value, 'occurred_at');
  if (!/[zZ]|[+-]\d\d:\d\d$/.test(text) || !Number.isFinite(Date.parse(text))) {
    throw new TypeError('occurred_at must be an ISO timestamp with timezone');
  }
  return new Date(text).toISOString();
}
function amountText(value) { return decimal(value); }
function mul(a, b) { return (a * b) / SCALE; }
function journalLine(account, code, debit, credit = 0n) {
  return { account, currency: code, debit: amountText(debit), credit: amountText(credit) };
}
function validateJournal(lines) {
  if (!Array.isArray(lines) || lines.length < 2) throw new Error('transaction needs at least two journal lines');
  const legs = lines.map((line) => {
    const debit = units(line.debit, 'debit');
    const credit = units(line.credit, 'credit');
    if (debit < 0n || credit < 0n || (debit > 0n && credit > 0n)) throw new Error('journal line must have one non-negative debit or credit');
    if (!line.account) throw new Error('journal line account is required');
    return { commodity: line.currency, amount: amountText(debit - credit) };
  });
  validateBalanced({ legs });
  return true;
}
function makeLines(specs) {
  const lines = specs.filter((x) => x.debit !== 0n || x.credit !== 0n)
    .map((x) => journalLine(x.account, x.currency, x.debit, x.credit));
  validateJournal(lines);
  return lines;
}
function base(tx) {
  return {
    idempotency_key: requiredText(tx.idempotency_key, 'idempotency_key'),
    account_id: requiredText(tx.account_id, 'account_id'),
    occurred_at: timestamp(tx.occurred_at),
    type: requiredText(tx.type, 'type'),
  };
}

/** Build balanced double-entry lines for a buy; buy fees are capitalized into tax-lot basis. */
export function buildBuyPosting(tx) {
  const b = base({ ...tx, type: 'buy' });
  const code = currency(tx.currency);
  const instrument = requiredText(tx.instrument_id, 'instrument_id');
  const quantity = positive(tx.quantity, 'quantity');
  const unitPrice = positive(tx.unit_price, 'unit_price');
  const fee = positive(tx.fee ?? '0', 'fee', { allowZero: true });
  const notional = mul(quantity, unitPrice);
  if (notional <= 0n) throw new RangeError('trade notional rounds to zero at 8 decimal places');
  const cost = notional + fee;
  const lines = makeLines([
    { account: `investment:${b.account_id}:${instrument}`, currency: code, debit: cost, credit: 0n },
    { account: `cash:${b.account_id}`, currency: code, debit: 0n, credit: cost },
  ]);
  return { ...b, instrument_id: instrument, currency: code, quantity: amountText(quantity), unit_price: amountText(unitPrice), notional: amountText(notional), fee: amountText(fee), cost_basis: amountText(cost), journal: lines };
}

/** Build a sale posting, allocating FIFO lots and recognizing realized gain/loss. */
export function buildSellPosting(tx, openLots) {
  const b = base({ ...tx, type: 'sell' });
  const code = currency(tx.currency);
  const instrument = requiredText(tx.instrument_id, 'instrument_id');
  const quantity = positive(tx.quantity, 'quantity');
  const unitPrice = positive(tx.unit_price, 'unit_price');
  const fee = positive(tx.fee ?? '0', 'fee', { allowZero: true });
  const gross = mul(quantity, unitPrice);
  if (gross <= 0n || fee > gross) throw new RangeError('sale proceeds must be positive and fee cannot exceed gross proceeds');
  let remaining = quantity;
  let basis = 0n;
  const allocations = [];
  const candidates = [...openLots].filter((lot) => lot.account_id === b.account_id && lot.instrument_id === instrument && lot.currency === code && units(lot.remaining_quantity) > 0n)
    .sort((a, z) => a.acquired_at.localeCompare(z.acquired_at) || a.lot_id.localeCompare(z.lot_id));
  for (const lot of candidates) {
    if (remaining === 0n) break;
    const available = units(lot.remaining_quantity);
    const used = available < remaining ? available : remaining;
    const lotBasis = units(lot.remaining_basis);
    const allocatedBasis = used === available ? lotBasis : (lotBasis * used) / available;
    allocations.push({ lot_id: lot.lot_id, quantity: amountText(used), cost_basis: amountText(allocatedBasis) });
    remaining -= used;
    basis += allocatedBasis;
  }
  if (remaining !== 0n) throw new RangeError(`insufficient position; short by ${amountText(remaining)}`);
  const proceeds = gross - fee;
  const gain = proceeds - basis;
  const specs = [
    { account: `cash:${b.account_id}`, currency: code, debit: proceeds, credit: 0n },
    { account: `investment:${b.account_id}:${instrument}`, currency: code, debit: 0n, credit: basis },
    { account: `brokerage_fee:${b.account_id}`, currency: code, debit: fee, credit: 0n },
  ];
  if (gain > 0n) specs.push({ account: `realized_gain:${b.account_id}`, currency: code, debit: 0n, credit: gain });
  else if (gain < 0n) specs.push({ account: `realized_loss:${b.account_id}`, currency: code, debit: -gain, credit: 0n });
  const lines = makeLines(specs);
  return { ...b, instrument_id: instrument, currency: code, quantity: amountText(quantity), unit_price: amountText(unitPrice), gross_proceeds: amountText(gross), fee: amountText(fee), proceeds: amountText(proceeds), cost_basis: amountText(basis), realized_gain: amountText(gain), lot_allocations: allocations, journal: lines };
}

/** Post gross dividend income, net cash, and withheld tax as three balanced lines. */
export function buildDividendPosting(tx) {
  const b = base({ ...tx, type: 'dividend' });
  const code = currency(tx.currency);
  const instrument = requiredText(tx.instrument_id, 'instrument_id');
  const gross = positive(tx.gross_amount, 'gross_amount');
  const withholding = positive(tx.withholding_tax ?? '0', 'withholding_tax', { allowZero: true });
  if (withholding > gross) throw new RangeError('withholding_tax cannot exceed gross_amount');
  const net = gross - withholding;
  const lines = makeLines([
    { account: `cash:${b.account_id}`, currency: code, debit: net, credit: 0n },
    { account: `withholding_tax_expense:${b.account_id}`, currency: code, debit: withholding, credit: 0n },
    { account: `dividend_income:${b.account_id}:${instrument}`, currency: code, debit: 0n, credit: gross },
  ]);
  return { ...b, instrument_id: instrument, currency: code, gross_amount: amountText(gross), withholding_tax: amountText(withholding), net_amount: amountText(net), journal: lines };
}

/** Record tax accrual (expense/payable) or payment (payable/cash). */
export function buildTaxPosting(tx) {
  const b = base({ ...tx, type: 'tax' });
  const code = currency(tx.currency);
  const taxType = requiredText(tx.tax_type, 'tax_type');
  const amount = positive(tx.amount, 'amount');
  const lines = tx.action === 'accrual'
    ? makeLines([
      { account: `tax_expense:${b.account_id}:${taxType}`, currency: code, debit: amount, credit: 0n },
      { account: `tax_payable:${b.account_id}:${taxType}`, currency: code, debit: 0n, credit: amount },
    ])
    : tx.action === 'payment'
      ? makeLines([
        { account: `tax_payable:${b.account_id}:${taxType}`, currency: code, debit: amount, credit: 0n },
        { account: `cash:${b.account_id}`, currency: code, debit: 0n, credit: amount },
      ])
      : (() => { throw new TypeError('tax action must be accrual or payment'); })();
  return { ...b, action: tx.action, tax_type: taxType, currency: code, amount: amountText(amount), journal: lines };
}

function currentLots(events) {
  const lots = new Map();
  for (const event of events) {
    if (event.type === 'buy') {
      lots.set(event.lot_id, { lot_id: event.lot_id, account_id: event.account_id, instrument_id: event.instrument_id, currency: event.currency, acquired_at: event.occurred_at, original_quantity: event.quantity, original_basis: event.cost_basis, remaining_quantity: event.quantity, remaining_basis: event.cost_basis });
    } else if (event.type === 'sell') {
      for (const allocation of event.lot_allocations) {
        const lot = lots.get(allocation.lot_id);
        if (!lot) throw new Error(`ledger corruption: unknown consumed tax lot ${allocation.lot_id}`);
        const leftQty = units(lot.remaining_quantity) - units(allocation.quantity);
        const leftBasis = units(lot.remaining_basis) - units(allocation.cost_basis);
        if (leftQty < 0n || leftBasis < 0n) throw new Error(`ledger corruption: tax lot ${lot.lot_id} over-consumed`);
        lot.remaining_quantity = amountText(leftQty);
        lot.remaining_basis = amountText(leftBasis);
      }
    }
  }
  return [...lots.values()].filter((lot) => units(lot.remaining_quantity) > 0n).sort((a, b) => a.acquired_at.localeCompare(b.acquired_at) || a.lot_id.localeCompare(b.lot_id));
}

/** Rebuild account balances, positions, and open tax lots exclusively from immutable posted events. */
export function projectAccounting(state) {
  const events = state?.events || [];
  const balances = new Map();
  const positions = new Map();
  for (const event of events) {
    validateJournal(event.journal);
    for (const line of event.journal) {
      const key = `${line.account}|${line.currency}`;
      balances.set(key, (balances.get(key) || 0n) + units(line.debit) - units(line.credit));
    }
    if (event.type === 'buy' || event.type === 'sell') {
      const key = `${event.account_id}|${event.instrument_id}`;
      const delta = units(event.type === 'buy' ? event.quantity : `-${event.quantity}`);
      const next = (positions.get(key) || 0n) + delta;
      if (next < 0n) throw new Error(`ledger corruption: negative position for ${key}`);
      positions.set(key, next);
    }
  }
  return {
    account_balances: [...balances].map(([key, value]) => { const [account, code] = key.split('|'); return { account, currency: code, balance: amountText(value) }; }).sort((a, b) => a.account.localeCompare(b.account) || a.currency.localeCompare(b.currency)),
    positions: [...positions].filter(([, quantity]) => quantity > 0n).map(([key, quantity]) => { const [account_id, instrument_id] = key.split('|'); return { account_id, instrument_id, quantity: amountText(quantity) }; }).sort((a, b) => a.account_id.localeCompare(b.account_id) || a.instrument_id.localeCompare(b.instrument_id)),
    tax_lots: currentLots(events),
  };
}

function canonicalRows(rows, keyFields, valueFields) {
  if (!Array.isArray(rows)) throw new TypeError('reconciliation input must be an array');
  return new Map(rows.map((row) => {
    const key = keyFields.map((field) => requiredText(String(row[field] ?? ''), field)).join('|');
    const value = valueFields.map((field) => amountText(units(row[field], field))).join('|');
    return [key, value];
  }));
}
function compareRows(expectedRows, reportedRows, keyFields, valueFields) {
  const expected = canonicalRows(expectedRows, keyFields, valueFields);
  const reported = canonicalRows(reportedRows, keyFields, valueFields);
  const keys = [...new Set([...expected.keys(), ...reported.keys()])].sort();
  const differences = keys.filter((key) => expected.get(key) !== reported.get(key)).map((key) => ({ key, expected: expected.get(key) ?? null, reported: reported.get(key) ?? null }));
  return { status: differences.length ? 'mismatch' : 'reconciled', differences };
}
export function reconcilePositions(state, reportedPositions) {
  return compareRows(projectAccounting(state).positions, reportedPositions, ['account_id', 'instrument_id'], ['quantity']);
}
export function reconcileTaxLots(state, reportedLots) {
  return compareRows(projectAccounting(state).tax_lots, reportedLots, ['lot_id'], ['remaining_quantity', 'remaining_basis']);
}

/**
 * Atomically append and post one transaction in a pure immutable state transition.
 * Persist the returned state in a durable transaction in the host (the module itself does not store data).
 */
export function postAccountingTransaction(state = { events: [] }, tx) {
  if (!Array.isArray(state.events)) throw new TypeError('accounting state.events must be an array');
  const type = requiredText(tx?.type, 'type');
  const accountId = requiredText(tx?.account_id, 'account_id');
  const key = requiredText(tx?.idempotency_key, 'idempotency_key');
  const fingerprint = sha256(tx);
  const previous = state.events.find((event) => event.account_id === accountId && event.idempotency_key === key);
  if (previous) {
    if (previous.fingerprint !== fingerprint) throw new Error('idempotency key already used with different transaction');
    return { state, event: previous, duplicate: true };
  }
  const posting = type === 'buy' ? buildBuyPosting(tx)
    : type === 'sell' ? buildSellPosting(tx, currentLots(state.events))
      : type === 'dividend' ? buildDividendPosting(tx)
        : type === 'tax' ? buildTaxPosting(tx)
          : (() => { throw new TypeError('unsupported accounting transaction type'); })();
  validateJournal(posting.journal);
  const id = sha256(`${accountId}:${key}`);
  const event = {
    ...posting,
    id,
    fingerprint,
    status: 'posted',
    posted_at: new Date().toISOString(),
    lot_id: type === 'buy' ? `${id}:lot` : undefined,
  };
  const next = { ...state, events: [...state.events, event] };
  // Rebuild every projection before returning; any invariant failure aborts the caller's commit.
  projectAccounting(next);
  const totals = new Map();
  for (const line of event.journal) {
    const net = units(line.debit) - units(line.credit);
    totals.set(line.currency, (totals.get(line.currency) || 0n) + net);
  }
  if ([...totals.values()].some((value) => value !== 0n)) throw new Error('debit and credit totals do not balance');
  return { state: next, event, duplicate: false };
}
