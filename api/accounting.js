import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { accountingSummary, cashAvailability, postCashFunding, postTrade, settleTrade } from '../lib/settlement.js';

const dbFile = process.env.QUANT_ACCOUNTING_DB || path.join(process.cwd(), 'data', 'accounting.json');
let queue = Promise.resolve();
async function load() {
  try { const db = JSON.parse(await readFile(dbFile, 'utf8')); if (!Array.isArray(db.events)) throw new Error('accounting ledger is corrupt'); return db; }
  catch (error) { if (error.code === 'ENOENT') return { events: [] }; throw error; }
}
async function save(db) {
  await mkdir(path.dirname(dbFile), { recursive: true });
  const tmp = `${dbFile}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
  await rename(tmp, dbFile);
}
async function mutate(fn) {
  const operation = queue.then(async () => { const current = await load(); const result = fn(current); if (!result.duplicate) await save(result.state); return result; });
  queue = operation.catch(() => {});
  return operation;
}
const json = (res, status, value) => { res.statusCode = status; res.setHeader('content-type', 'application/json; charset=utf-8'); res.setHeader('cache-control', 'no-store'); res.end(JSON.stringify(value)); };
async function readBody(req) {
  let raw = ''; for await (const chunk of req) { raw += chunk; if (raw.length > 100_000) throw new Error('request too large'); }
  const value = JSON.parse(raw || '{}'); if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('JSON object required'); return value;
}
export async function handleAccounting(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/api/accounting') return json(res, 200, accountingSummary(await load()));
    if (req.method === 'GET' && url.pathname === '/api/accounting/cash-availability') return json(res, 200, cashAvailability(await load()));
    if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
    const input = await readBody(req);
    const result = await mutate((state) => {
      if (url.pathname === '/api/accounting/trades') return postTrade(state, input);
      if (url.pathname === '/api/accounting/funding') return postCashFunding(state, input);
      if (url.pathname === '/api/accounting/settlements') return settleTrade(state, input);
      throw new Error('not found');
    });
    return json(res, result.duplicate ? 200 : 201, { event: result.event, duplicate: result.duplicate, summary: accountingSummary(result.state) });
  } catch (error) {
    const status = error.message === 'not found' ? 404 : error.message === 'request too large' ? 413 : 400;
    return json(res, status, { error: error.message || 'bad request' });
  }
}
export default (req, res) => handleAccounting(req, res);
