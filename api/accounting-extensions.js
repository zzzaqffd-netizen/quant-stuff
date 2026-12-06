import { Pool } from 'pg';
import { accountingSummary, cashAvailability } from '../lib/settlement.js';
import { extendedLotSummary, postDividend, postDividendReinvestment, postSplit } from '../lib/accounting-extensions.js';

let pool;
function db() {
  if (!process.env.DATABASE_URL) { const error = new Error('DATABASE_URL is required'); error.status = 503; throw error; }
  return pool ||= new Pool({ connectionString: process.env.DATABASE_URL, max: Number(process.env.PG_POOL_MAX || 5), idleTimeoutMillis: 10_000, connectionTimeoutMillis: 5_000, application_name: 'quant-stuff-actions' });
}
async function getState(account_id) {
  const rows = await db().query('SELECT event_payload FROM accounting_events WHERE account_id = $1 ORDER BY sequence_id', [account_id]);
  return { events: rows.rows.map((row) => row.event_payload) };
}
async function append(account_id, operation) {
  const client = await db().connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [account_id]);
    const rows = await client.query('SELECT event_payload FROM accounting_events WHERE account_id = $1 ORDER BY sequence_id', [account_id]);
    const state = { events: rows.rows.map((row) => row.event_payload) };
    const result = operation(state);
    if (!result.duplicate) {
      const event = result.event;
      await client.query(`INSERT INTO accounting_events(event_id, account_id, idempotency_key, event_type, occurred_at, trade_id, event_payload)
        VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)`, [event.id, account_id, event.idempotency_key, event.type, event.occurred_at, event.trade_id || null, JSON.stringify(event)]);
      for (let i = 0; i < event.journal.length; i++) {
        const line = event.journal[i];
        await client.query(`INSERT INTO accounting_journal_lines(event_id,line_number,account_code,currency,debit,credit) VALUES($1,$2,$3,$4,$5,$6)`, [event.id, i + 1, line.account, line.currency, line.debit, line.credit]);
      }
    }
    await client.query('COMMIT');
    return { ...result, state: result.duplicate ? state : { events: [...state.events, result.event] } };
  } catch (error) { try { await client.query('ROLLBACK'); } catch {} if (error.code === '23505') { error.status = 409; error.message = 'duplicate event/idempotency key'; } throw error; }
  finally { client.release(); }
}
const json = (res, status, value) => { res.statusCode = status; res.setHeader('content-type', 'application/json; charset=utf-8'); res.setHeader('cache-control', 'no-store'); res.end(JSON.stringify(value)); };
async function body(req) { let raw=''; for await (const chunk of req) { raw += chunk; if (raw.length > 100_000) throw Object.assign(new Error('request too large'), {status:413}); } const value=JSON.parse(raw||'{}'); if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('JSON object required'); return value; }
export async function handleExtensions(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/api/accounting/lots') {
      const account_id = url.searchParams.get('account_id');
      if (!account_id) throw new Error('account_id is required');
      const state = await getState(account_id);
      return json(res, 200, extendedLotSummary(state));
    }
    if (req.method !== 'POST') throw Object.assign(new Error('method not allowed'), {status:405});
    const input = await body(req);
    const account_id = input.account_id;
    let result;
    if (url.pathname === '/api/accounting/dividends') result = await append(account_id, (state) => postDividend(state, input));
    else if (url.pathname === '/api/accounting/reinvestments') result = await append(account_id, (state) => postDividendReinvestment(state, input));
    else if (url.pathname === '/api/accounting/corporate-actions') result = await append(account_id, (state) => postSplit(state, input));
    else throw Object.assign(new Error('not found'), {status:404});
    const summary = accountingSummary(result.state);
    const extended = extendedLotSummary(result.state);
    summary.tax_lots = extended.tax_lots;
    summary.positions = extended.positions;
    return json(res, result.duplicate ? 200 : 201, { event: result.event, duplicate: result.duplicate, summary, cash_availability: cashAvailability(result.state) });
  } catch (error) { return json(res, error.status || (error.message === 'not found' ? 404 : 400), { error: error.message || 'bad request' }); }
}
export default (req, res) => handleExtensions(req, res);
