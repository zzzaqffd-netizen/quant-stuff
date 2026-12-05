import { Pool } from 'pg';
import { accountingSummary, cashAvailability, postCashFunding, postTrade, settleTrade } from './settlement.js';

let pool;
function databasePool() {
  if (!process.env.DATABASE_URL) {
    const error = new Error('DATABASE_URL is required; configure a managed PostgreSQL database');
    error.status = 503;
    throw error;
  }
  if (!pool) pool = new Pool({ connectionString: process.env.DATABASE_URL, max: Number(process.env.PG_POOL_MAX || 5), idleTimeoutMillis: 10_000, connectionTimeoutMillis: 5_000, application_name: 'quant-stuff-accounting' });
  return pool;
}

async function readEvents(client, accountId) {
  const result = await client.query('SELECT event_payload FROM accounting_events WHERE account_id = $1 ORDER BY sequence_id', [accountId]);
  return result.rows.map((row) => row.event_payload);
}

async function persistEvent(client, event) {
  await client.query(
    `INSERT INTO accounting_events (event_id, account_id, idempotency_key, event_type, occurred_at, trade_id, event_payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [event.id, event.account_id, event.idempotency_key, event.type, event.occurred_at, event.trade_id || null, JSON.stringify(event)],
  );
  for (let index = 0; index < event.journal.length; index += 1) {
    const entry = event.journal[index];
    await client.query(
      `INSERT INTO accounting_journal_lines (event_id, line_number, account_code, currency, debit, credit)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [event.id, index + 1, entry.account, entry.currency, entry.debit, entry.credit],
    );
  }
}

async function transact(accountId, operation) {
  const db = databasePool();
  const client = await db.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    // Serialize writes per ledger account across all API workers, not just within one Node process.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [accountId]);
    const state = { events: await readEvents(client, accountId) };
    const result = operation(state);
    if (!result.duplicate) await persistEvent(client, result.event);
    await client.query('COMMIT');
    return { ...result, state: result.duplicate ? state : { events: [...state.events, result.event] } };
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* preserve original failure */ }
    if (error.code === '40001' || error.code === '40P01') {
      error.status = 409;
      error.message = 'concurrent ledger update; safely retry with the same idempotency key';
    }
    if (error.code === '23505') {
      error.status = 409;
      error.message = 'ledger event conflicts with an existing idempotency key or settlement';
    }
    throw error;
  } finally {
    client.release();
  }
}

async function readAccount(accountId) {
  const db = databasePool();
  const result = await db.query('SELECT event_payload FROM accounting_events WHERE account_id = $1 ORDER BY sequence_id', [accountId]);
  return { events: result.rows.map((row) => row.event_payload) };
}

async function readAll() {
  const db = databasePool();
  const result = await db.query('SELECT event_payload FROM accounting_events ORDER BY sequence_id');
  return { events: result.rows.map((row) => row.event_payload) };
}

const json = (res, status, value) => {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(value));
};
async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 100_000) { const error = new Error('request too large'); error.status = 413; throw error; }
  }
  let value;
  try { value = JSON.parse(raw || '{}'); } catch { throw new Error('valid JSON body required'); }
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('JSON object required');
  return value;
}
const text = (value, field) => {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${field} is required`);
  return value.trim();
};

export async function handleAccounting(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/api/accounting') {
      const accountId = url.searchParams.get('account_id');
      const state = accountId ? await readAccount(text(accountId, 'account_id')) : await readAll();
      return json(res, 200, accountingSummary(state));
    }
    if (req.method === 'GET' && url.pathname === '/api/accounting/cash-availability') {
      const accountId = url.searchParams.get('account_id');
      const state = accountId ? await readAccount(text(accountId, 'account_id')) : await readAll();
      return json(res, 200, cashAvailability(state));
    }
    if (req.method !== 'POST') { const error = new Error('method not allowed'); error.status = 405; throw error; }
    const input = await readBody(req);
    let result;
    if (url.pathname === '/api/accounting/settlements') {
      const tradeId = text(input.trade_id, 'trade_id');
      const lookup = await databasePool().query('SELECT account_id FROM accounting_events WHERE event_id = $1 AND event_type IN (\'buy\', \'sell\')', [tradeId]);
      if (!lookup.rowCount) throw new Error('unknown trade_id');
      const accountId = lookup.rows[0].account_id;
      result = await transact(accountId, (state) => settleTrade(state, input));
    } else {
      const accountId = text(input.account_id, 'account_id');
      result = await transact(accountId, (state) => {
        if (url.pathname === '/api/accounting/trades') return postTrade(state, input);
        if (url.pathname === '/api/accounting/funding') return postCashFunding(state, input);
        throw new Error('not found');
      });
    }
    return json(res, result.duplicate ? 200 : 201, { event: result.event, duplicate: result.duplicate, summary: accountingSummary(result.state) });
  } catch (error) {
    const status = error.status || (error.message === 'not found' ? 404 : 400);
    return json(res, status, { error: error.status === 503 ? error.message : (error.message || 'bad request') });
  }
}
export default (req, res) => handleAccounting(req, res);
