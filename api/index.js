import { createHash } from 'node:crypto';
import { units, decimal } from '../lib/engine.js';
import { createSnapshot, reconcileSnapshots, valuePositionsInBase, previewCorporateAction } from '../lib/portfolio-tools.js';
import { readStore, transactStore } from '../lib/json-store.js';
import { createLedgerEvent, listLedgerEvents, reverseLedgerEvent, transitionLedgerEvent } from '../lib/ledger.js';
import { executeBacktest } from '../lib/backtest.js';
import {
  ingestObservation,
  ingestObservationCsv,
  observationsAsOf,
  registerMarketInstrument,
  registerProviderEvidence,
} from '../lib/data-evidence.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text = (value, field) => { if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} is required`); return value.trim(); };
const timestamp = (value, field) => {
  if (typeof value !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) throw new Error(`${field} must be an ISO timestamp with timezone`);
  return new Date(Date.parse(value)).toISOString();
};
const json = (res, status, value) => { res.statusCode = status; res.setHeader('content-type', 'application/json; charset=utf-8'); res.setHeader('cache-control', 'no-store'); res.end(JSON.stringify(value)); };
async function body(req) {
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 1_000_000) throw new Error('request too large'); }
  const value = JSON.parse(raw || '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('request body must be an object');
  return value;
}

export async function handle(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost');
    const route = url.pathname;
    if (req.method === 'GET' && route === '/api/health') return json(res, 200, { status: 'ok', mode: 'local-only', trading_enabled: false, broker_credentials: false });
    if (req.method === 'GET') {
      const db = await readStore();
      if (route === '/api/instruments') return json(res, 200, db.instruments);
      if (route === '/api/observations') return json(res, 200, db.observations);
      if (route === '/api/provider-evidence') return json(res, 200, db.provider_evidence || []);
      if (route === '/api/portfolios') return json(res, 200, db.portfolios);
      if (route === '/api/snapshots') return json(res, 200, db.snapshots);
      if (route === '/api/corporate-actions') return json(res, 200, db.corporate_actions);
      if (route === '/api/ledger/events') return json(res, 200, listLedgerEvents(db, url.searchParams.get('scope')));
      if (route === '/api/runs') return json(res, 200, db.runs || []);
      if (route.startsWith('/api/runs/')) {
        const run = (db.runs || []).find(item => item.id === decodeURIComponent(route.slice('/api/runs/'.length)));
        return run ? json(res, 200, run) : json(res, 404, { error: 'unknown run' });
      }
      if (route === '/api/observations/as-of') {
        const decision = timestamp(url.searchParams.get('decision_at'), 'decision_at');
        const id = text(url.searchParams.get('instrument_id'), 'instrument_id');
        return json(res, 200, observationsAsOf(db.observations, id, decision));
      }
      return json(res, 404, { error: 'not found' });
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
    const input = await body(req);
    if (route === '/api/backtests') return json(res, 201, await executeBacktest(input));
    if (route === '/api/reconciliations') {
      const db = await readStore();
      const expected = db.snapshots.find(item => item.id === input.expected_snapshot_id);
      const observed = db.snapshots.find(item => item.id === input.observed_snapshot_id);
      if (!expected || !observed) throw new Error('unknown snapshot id');
      return json(res, 200, reconcileSnapshots(expected, observed));
    }
    if (route === '/api/valuations/base') {
      const db = await readStore();
      if (!db.portfolios.some(item => item.id === input.portfolio_id)) throw new Error('unknown portfolio_id');
      return json(res, 200, valuePositionsInBase({ positions: input.positions, instruments: db.instruments, observations: db.observations, as_of: input.as_of, base_currency: input.base_currency }));
    }
    if (route === '/api/corporate-actions/preview') return json(res, 200, previewCorporateAction({ action: input.action, positions: input.positions || [] }));

    const result = await transactStore(db => {
      const ledgerAction = route.match(/^\/api\/ledger\/events\/([^/]+)\/(validate|post|review|reject|reversal)$/);
      if (route === '/api/ledger/events') return createLedgerEvent(db, input);
      if (ledgerAction) {
        const [, id, action] = ledgerAction;
        if (action === 'reversal') return reverseLedgerEvent(db, id, input);
        return transitionLedgerEvent(db, id, action, input.metadata || {});
      }
      if (route === '/api/provider-evidence') return registerProviderEvidence(db, input);
      if (route === '/api/instruments') {
        if (['crypto_spot', 'etf', 'fx_pair'].includes(String(input.kind).toLowerCase())) return registerMarketInstrument(db, input);
        const kind = text(input.kind, 'kind');
        const symbol = text(input.symbol, 'symbol').toUpperCase();
        const currency = text(input.currency, 'currency').toUpperCase();
        const fields = { equity: ['issuer', 'share_class', 'exchange', 'listing_currency'], cash: ['currency_code'] }[kind];
        if (!fields) throw new Error('unsupported instrument kind');
        const identity = Object.fromEntries(fields.map(field => [field, text(input[field], field)]));
        const id = hash({ kind, identity });
        let item = db.instruments.find(row => row.id === id);
        if (!item) { item = { id, kind, symbol, identity, currency }; db.instruments.push(item); }
        return item;
      }
      if (route === '/api/observations' || route === '/api/observations/manual') {
        return ingestObservation(db, input, { source_type: route.endsWith('/manual') ? 'manual' : (input.source_type || 'api') });
      }
      if (route === '/api/observations/csv') {
        if (typeof input.csv !== 'string') throw new Error('csv must be text');
        return ingestObservationCsv(db, input.csv);
      }
      if (route === '/api/portfolios') {
        const name = text(input.name, 'name');
        const reporting_currency = text(input.reporting_currency, 'reporting_currency').toUpperCase();
        const idempotency_key = text(input.idempotency_key, 'idempotency_key');
        const id = hash(`portfolio:${idempotency_key}`);
        const item = { id, name, reporting_currency };
        const previous = db.portfolios.find(row => row.id === id);
        if (previous && JSON.stringify(previous) !== JSON.stringify(item)) throw new Error('idempotency key reused with different portfolio');
        if (!previous) db.portfolios.push(item);
        return previous || item;
      }
      if (route === '/api/flows') {
        const portfolio_id = text(input.portfolio_id, 'portfolio_id');
        if (!db.portfolios.some(row => row.id === portfolio_id)) throw new Error('unknown portfolio_id');
        const idempotency_key = text(input.idempotency_key, 'idempotency_key');
        const amount = decimal(units(input.amount, 'amount'));
        if (units(amount) <= 0n) throw new Error('flow amount must be positive');
        if (!['contribution', 'withdrawal'].includes(input.kind)) throw new Error('flow kind must be contribution or withdrawal');
        const item = { id: hash(`${portfolio_id}:${idempotency_key}`), portfolio_id, idempotency_key, amount, currency: text(input.currency, 'currency').toUpperCase(), occurred_at: timestamp(input.occurred_at, 'occurred_at'), kind: input.kind };
        const previous = db.flows.find(row => row.id === item.id);
        if (previous && JSON.stringify(previous) !== JSON.stringify(item)) throw new Error('idempotency key reused with different flow');
        if (!previous) db.flows.push(item);
        return previous || item;
      }
      if (route === '/api/valuations') {
        const portfolio_id = text(input.portfolio_id, 'portfolio_id');
        if (!db.portfolios.some(row => row.id === portfolio_id)) throw new Error('unknown portfolio_id');
        if (!['complete', 'partial', 'unavailable'].includes(input.coverage)) throw new Error('invalid valuation coverage');
        const item = { id: hash(input), portfolio_id, amount: input.amount == null ? null : decimal(units(input.amount, 'amount')), currency: text(input.currency, 'currency').toUpperCase(), as_of: timestamp(input.as_of, 'as_of'), coverage: input.coverage };
        if (!db.valuations.some(row => row.id === item.id)) db.valuations.push(item);
        return item;
      }
      if (route === '/api/snapshots') {
        const portfolio_id = text(input.portfolio_id, 'portfolio_id');
        if (!db.portfolios.some(row => row.id === portfolio_id)) throw new Error('unknown portfolio_id');
        const item = createSnapshot(input);
        for (const row of item.positions) if (!db.instruments.some(instrument => instrument.id === row.instrument_id)) throw new Error(`unknown instrument_id: ${row.instrument_id}`);
        const old = db.snapshots.find(row => row.portfolio_id === portfolio_id && row.snapshot_key === item.snapshot_key);
        if (old && old.id !== item.id) throw new Error('snapshot_key already used with different snapshot content');
        if (!old) db.snapshots.push(item);
        return old || item;
      }
      if (route === '/api/corporate-actions') {
        const plan = previewCorporateAction({ action: input.action, positions: input.positions || [] });
        const old = db.corporate_actions.find(row => row.action.idempotency_key === plan.action.idempotency_key);
        if (old && old.id !== plan.id) throw new Error('idempotency key reused with different corporate action');
        if (!old) db.corporate_actions.push(plan);
        return old || plan;
      }
      throw new Error('not found');
    });
    return json(res, 201, result);
  } catch (error) {
    const status = error.message === 'not found' ? 404 : error.message === 'request too large' ? 413 : error.message.includes('lock timeout') ? 503 : 400;
    return json(res, status, { error: error.message || 'bad request' });
  }
}
export default handle;
