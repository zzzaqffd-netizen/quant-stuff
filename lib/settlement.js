import { decimal, sha256, units, validateBalanced } from './engine.js';
import { buildBuyPosting, buildSellPosting, projectAccounting, postAccountingTransaction } from './accounting.js';

const SCALE = 100000000n;
const text = (value, field) => {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${field} is required`);
  return value.trim();
};
const money = (value, field) => {
  const amount = units(value, field);
  if (amount <= 0n) throw new RangeError(`${field} must be positive`);
  return amount;
};
const currency = (value) => {
  const result = text(value, 'currency').toUpperCase();
  if (!/^[A-Z][A-Z0-9]{2,11}$/.test(result)) throw new TypeError('invalid currency code');
  return result;
};
const iso = (value, field) => {
  const raw = text(value, field);
  if (!/[zZ]|[+-]\d\d:\d\d$/.test(raw) || !Number.isFinite(Date.parse(raw))) throw new TypeError(`${field} must be an ISO timestamp with timezone`);
  return new Date(raw).toISOString();
};
const line = (account, code, debit, credit) => ({ account, currency: code, debit: decimal(debit), credit: decimal(credit) });
const validate = (event) => validateBalanced({ legs: event.journal.map((x) => ({ commodity: x.currency, amount: decimal(units(x.debit) - units(x.credit)) })) });

/**
 * Append a trade-date posting without pretending the broker has settled cash.
 * Buy cost is reserved in unsettled_payable; sale proceeds remain in unsettled_receivable.
 */
export function postTrade(state = { events: [] }, tx) {
  const tradeDate = iso(tx.trade_date ?? tx.occurred_at, 'trade_date');
  const settlementDate = iso(tx.settlement_date, 'settlement_date');
  if (Date.parse(settlementDate) < Date.parse(tradeDate)) throw new RangeError('settlement_date cannot precede trade_date');
  const input = { ...tx, occurred_at: tradeDate };
  const result = tx.type === 'buy' ? buildBuyPosting(input)
    : tx.type === 'sell' ? buildSellPosting(input, projectAccounting(state).tax_lots)
      : (() => { throw new TypeError('trade type must be buy or sell'); })();
  const fingerprint = sha256({ ...tx, occurred_at: tradeDate, settlement_date: settlementDate });
  const prior = state.events.find((event) => event.account_id === result.account_id && event.idempotency_key === result.idempotency_key);
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw new Error('idempotency key already used with different transaction');
    return { state, event: prior, duplicate: true };
  }
  const id = sha256(`${result.account_id}:${result.idempotency_key}`);
  const journal = result.journal.map((entry) => {
    if (entry.account === `cash:${result.account_id}`) {
      return { ...entry, account: `${tx.type === 'buy' ? 'unsettled_payable' : 'unsettled_receivable'}:${result.account_id}:${id}` };
    }
    return entry;
  });
  const event = { ...result, id, fingerprint, journal, settlement_date: settlementDate, settlement_status: 'unsettled', status: 'posted', posted_at: new Date().toISOString(), lot_id: tx.type === 'buy' ? `${id}:lot` : undefined };
  validate(event);
  const next = { ...state, events: [...state.events, event] };
  projectAccounting(next);
  return { state: next, event, duplicate: false };
}

/** Funding is an explicit balanced event; it is settled cash available to spend. */
export function postCashFunding(state = { events: [] }, tx) {
  const account_id = text(tx.account_id, 'account_id');
  const idempotency_key = text(tx.idempotency_key, 'idempotency_key');
  const code = currency(tx.currency);
  const amount = money(tx.amount, 'amount');
  const occurred_at = iso(tx.occurred_at, 'occurred_at');
  const fingerprint = sha256({ type: 'cash_funding', account_id, idempotency_key, currency: code, amount: decimal(amount), occurred_at });
  const previous = state.events.find((event) => event.account_id === account_id && event.idempotency_key === idempotency_key);
  if (previous) {
    if (previous.fingerprint !== fingerprint) throw new Error('idempotency key already used with different transaction');
    return { state, event: previous, duplicate: true };
  }
  const id = sha256(`${account_id}:${idempotency_key}`);
  const event = { id, type: 'cash_funding', account_id, idempotency_key, fingerprint, currency: code, amount: decimal(amount), occurred_at, status: 'posted', posted_at: new Date().toISOString(), journal: [line(`cash:${account_id}`, code, amount, 0n), line(`contributed_capital:${account_id}`, code, 0n, amount)] };
  validate(event);
  const next = { ...state, events: [...state.events, event] };
  return { state: next, event, duplicate: false };
}

/** Settle one trade once, using its recorded settlement date and direction. */
export function settleTrade(state = { events: [] }, { trade_id, idempotency_key, settled_at }) {
  trade_id = text(trade_id, 'trade_id');
  idempotency_key = text(idempotency_key, 'idempotency_key');
  settled_at = iso(settled_at, 'settled_at');
  const trade = state.events.find((event) => event.id === trade_id && ['buy', 'sell'].includes(event.type));
  if (!trade) throw new Error('unknown trade_id');
  if (Date.parse(settled_at) < Date.parse(trade.settlement_date)) throw new Error('trade is not due for settlement');
  const fingerprint = sha256({ type: 'settlement', trade_id, idempotency_key, settled_at });
  const prior = state.events.find((event) => event.type === 'settlement' && event.trade_id === trade_id);
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw new Error('trade already settled');
    return { state, event: prior, duplicate: true };
  }
  const code = trade.currency;
  const id = sha256(`${trade.account_id}:${idempotency_key}`);
  let journal;
  if (trade.type === 'buy') {
    const payable = `${trade.type === 'buy' ? 'unsettled_payable' : 'unsettled_receivable'}:${trade.account_id}:${trade.id}`;
    const amount = units(trade.cost_basis);
    journal = [line(payable, code, amount, 0n), line(`cash:${trade.account_id}`, code, 0n, amount)];
  } else {
    const receivable = `unsettled_receivable:${trade.account_id}:${trade.id}`;
    const amount = units(trade.proceeds);
    journal = [line(`cash:${trade.account_id}`, code, amount, 0n), line(receivable, code, 0n, amount)];
  }
  const event = { id, type: 'settlement', account_id: trade.account_id, idempotency_key, fingerprint, trade_id, currency: code, occurred_at: settled_at, status: 'posted', posted_at: new Date().toISOString(), journal };
  validate(event);
  const next = { ...state, events: [...state.events, event] };
  projectAccounting(next);
  return { state: next, event, duplicate: false };
}

/** Settled cash less unsettled purchase obligations; unsettled sales are deliberately excluded. */
export function cashAvailability(state) {
  const balances = new Map();
  for (const event of state?.events || []) for (const entry of event.journal) {
    const key = `${event.account_id}|${entry.currency}`;
    balances.set(key, (balances.get(key) || 0n) + units(entry.debit) - units(entry.credit));
  }
  return [...balances].map(([key, amount]) => {
    const [account_id, code] = key.split('|');
    const cash = (state.events || []).filter((event) => event.account_id === account_id).flatMap((event) => event.journal)
      .filter((entry) => entry.account === `cash:${account_id}` && entry.currency === code)
      .reduce((sum, entry) => sum + units(entry.debit) - units(entry.credit), 0n);
    const obligations = (state.events || []).filter((event) => event.account_id === account_id).flatMap((event) => event.journal)
      .filter((entry) => entry.account.startsWith(`unsettled_payable:${account_id}:`) && entry.currency === code)
      .reduce((sum, entry) => sum + units(entry.debit) - units(entry.credit), 0n);
    return { account_id, currency: code, settled_cash: decimal(cash), unsettled_buy_obligations: decimal(-obligations), available_cash: decimal(cash + obligations) };
  }).filter((row, i, all) => all.findIndex((x) => x.account_id === row.account_id && x.currency === row.currency) === i)
    .sort((a, b) => a.account_id.localeCompare(b.account_id) || a.currency.localeCompare(b.currency));
}

export function accountingSummary(state) {
  const projection = projectAccounting(state);
  return { ...projection, cash_availability: cashAvailability(state), events: (state.events || []).map(({ journal, ...event }) => ({ ...event, journal })) };
}

// Keep this import used as a defensive invariant for adapters which still use the legacy event lifecycle.
export { postAccountingTransaction };
