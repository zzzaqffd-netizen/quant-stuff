import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const empty = () => ({ instruments: [], observations: [], portfolios: [], flows: [], valuations: [] });
const file = process.env.QUANT_STUFF_DB || path.join(process.cwd(), 'data', 'store.json');
let queue = Promise.resolve();
const hash = (value) => createHash('sha256').update(value).digest('hex');
const canonical = (value) => JSON.stringify(value, Object.keys(value).sort());

async function load() {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return empty(); throw error; }
}
async function save(db) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(db, null, 2));
  const { rename } = await import('node:fs/promises');
  await rename(tmp, file);
}
async function mutate(fn) {
  const run = queue.then(async () => { const db = await load(); const result = await fn(db); await save(db); return result; });
  queue = run.catch(() => {});
  return run;
}
const text = (value, field) => {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} is required`);
  return value.trim();
};
const decimal = (value, field) => {
  if (!(typeof value === 'string' || Number.isSafeInteger(value)) || !/^-?\d+(\.\d+)?$/.test(String(value))) throw new Error(`${field} must be a decimal string or integer`);
  return String(value);
};
const timestamp = (value, field) => {
  const date = new Date(text(value, field));
  if (!Number.isFinite(date.getTime()) || !/[zZ]|[+-]\d\d:\d\d$/.test(value)) throw new Error(`${field} must be an ISO timestamp with timezone`);
  return date.toISOString();
};
const json = (res, status, body) => {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
};
async function body(req) {
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 1_000_000) throw new Error('request too large'); }
  const parsed = JSON.parse(raw || '{}');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('JSON object required');
  return parsed;
}

export async function handle(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost');
    const route = url.pathname;
    if (req.method === 'GET' && route === '/api/health') return json(res, 200, { status: 'ok', mode: 'local-only', trading_enabled: false });
    if (req.method === 'GET') {
      const db = await load();
      if (route === '/api/instruments') return json(res, 200, db.instruments);
      if (route === '/api/portfolios') return json(res, 200, db.portfolios);
      if (route === '/api/observations/as-of') {
        const cutoff = timestamp(url.searchParams.get('decision_at'), 'decision_at');
        const rows = db.observations.filter(x => x.instrument_id === url.searchParams.get('instrument_id') && x.available_at && x.available_at <= cutoff).sort((a,b) => a.effective_at.localeCompare(b.effective_at));
        return json(res, 200, rows);
      }
      return json(res, 404, { error: 'not found' });
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
    const input = await body(req);
    const result = await mutate(db => {
      if (route === '/api/instruments') {
        const kind = text(input.kind, 'kind');
        const symbol = text(input.symbol, 'symbol').toUpperCase();
        const currency = text(input.currency, 'currency').toUpperCase();
        const fields = { crypto_spot: ['network','asset'], equity: ['issuer','share_class','exchange','listing_currency'], etf: ['issuer','share_class','exchange','listing_currency'], cash: ['currency_code'], fx_pair: ['base','quote'] }[kind];
        if (!fields) throw new Error('unsupported instrument kind');
        const identity = Object.fromEntries(fields.map(k => [k, text(input[k], k)]));
        const id = hash(`${kind}:${JSON.stringify(identity)}`);
        let item = db.instruments.find(x => x.id === id);
        if (!item) { item = { id, kind, symbol, identity, currency }; db.instruments.push(item); }
        return item;
      }
      if (route === '/api/observations') {
        const instrument_id = text(input.instrument_id, 'instrument_id');
        if (!db.instruments.some(x => x.id === instrument_id)) throw new Error('unknown instrument_id');
        const item = { id: hash(JSON.stringify(input)), instrument_id, value: decimal(input.value, 'value'), unit: text(input.unit, 'unit'), effective_at: timestamp(input.effective_at, 'effective_at'), available_at: input.available_at == null ? null : timestamp(input.available_at, 'available_at'), source: text(input.source, 'source'), rights: text(input.rights, 'rights'), source_version: text(input.source_version, 'source_version'), quality: input.quality || 'unqualified' };
        if (!db.observations.some(x => x.id === item.id)) db.observations.push(item);
        return item;
      }
      if (route === '/api/portfolios') {
        const name = text(input.name, 'name'); const reporting_currency = text(input.reporting_currency, 'reporting_currency').toUpperCase();
        const item = { id: hash(`${name}:${reporting_currency}:${Date.now()}:${Math.random()}`), name, reporting_currency };
        db.portfolios.push(item); return item;
      }
      if (route === '/api/flows') {
        const portfolio_id = text(input.portfolio_id, 'portfolio_id');
        if (!db.portfolios.some(x => x.id === portfolio_id)) throw new Error('unknown portfolio_id');
        const idempotency_key = text(input.idempotency_key, 'idempotency_key');
        const amount = decimal(input.amount, 'amount');
        if (Number(amount) <= 0) throw new Error('flow amount must be positive');
        if (!['contribution','withdrawal'].includes(input.kind)) throw new Error('kind must be contribution or withdrawal');
        const item = { id: hash(`${portfolio_id}:${idempotency_key}`), portfolio_id, idempotency_key, amount, currency: text(input.currency, 'currency').toUpperCase(), occurred_at: timestamp(input.occurred_at, 'occurred_at'), kind: input.kind };
        const previous = db.flows.find(x => x.portfolio_id === portfolio_id && x.idempotency_key === idempotency_key);
        if (previous && JSON.stringify(previous) !== JSON.stringify(item)) throw new Error('idempotency key already used with different input');
        if (!previous) db.flows.push(item);
        return previous || item;
      }
      if (route === '/api/valuations') {
        const portfolio_id = text(input.portfolio_id, 'portfolio_id');
        if (!db.portfolios.some(x => x.id === portfolio_id)) throw new Error('unknown portfolio_id');
        if (!['complete','partial','unavailable'].includes(input.coverage)) throw new Error('invalid coverage');
        if (input.coverage === 'complete' && input.amount == null) throw new Error('complete valuation requires amount');
        if (input.coverage === 'unavailable' && input.amount != null) throw new Error('unavailable valuation cannot assert an amount');
        const item = { id: hash(JSON.stringify(input)), portfolio_id, amount: input.amount == null ? null : decimal(input.amount, 'amount'), currency: text(input.currency, 'currency').toUpperCase(), as_of: timestamp(input.as_of, 'as_of'), coverage: input.coverage, provenance: input.provenance || [] };
        if (!db.valuations.some(x => x.id === item.id)) db.valuations.push(item);
        return item;
      }
      throw new Error('not found');
    });
    return json(res, 201, result);
  } catch (error) {
    const status = error.message === 'not found' ? 404 : error.message === 'request too large' ? 413 : 400;
    return json(res, status, { error: error.message || 'bad request' });
  }
}

export default handle;
