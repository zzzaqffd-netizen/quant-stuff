import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';

const dir = await mkdtemp(path.join(os.tmpdir(), 'quant-stuff-'));
process.env.QUANT_STUFF_DB = path.join(dir, 'store.json');
const { handle } = await import('../api/index.js');
const server = createServer(handle);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
const post = async (route, payload) => fetch(base+route, { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(payload) });
test.after(async () => { server.close(); await once(server, 'close'); await rm(dir, {recursive:true,force:true}); });

test('health indicates trading is disabled', async () => {
  const response = await fetch(base+'/api/health'); assert.equal(response.status, 200); assert.equal((await response.json()).trading_enabled, false);
});
test('instrument identity is explicit and repeatable', async () => {
  assert.equal((await post('/api/instruments',{kind:'crypto_spot',symbol:'BTC',currency:'USD'})).status,400);
  const body={kind:'crypto_spot',symbol:'btc',network:'bitcoin',asset:'BTC',currency:'USD'};
  const a=await (await post('/api/instruments',body)).json(); const b=await (await post('/api/instruments',body)).json(); assert.equal(a.id,b.id);
});
test('unknown and future observations are not visible as of the decision', async () => {
  const inst=await (await post('/api/instruments',{kind:'etf',symbol:'TST',issuer:'issuer',share_class:'common',exchange:'test',listing_currency:'USD',currency:'USD'})).json();
  const baseObs={instrument_id:inst.id,value:'10.25',unit:'USD/share',effective_at:'2025-01-01T00:00:00Z',source:'manual',rights:'user-entered',source_version:'1'};
  await post('/api/observations',baseObs);
  await post('/api/observations',{...baseObs,available_at:'2025-02-01T00:00:00Z'});
  const r=await fetch(`${base}/api/observations/as-of?instrument_id=${inst.id}&decision_at=2025-01-15T00:00:00Z`); assert.deepEqual(await r.json(),[]);
});
test('flow idempotency does not duplicate or silently alter the transaction', async () => {
  const p=await (await post('/api/portfolios',{name:'Test',reporting_currency:'USD'})).json();
  const f={portfolio_id:p.id,idempotency_key:'deposit-1',amount:'2000.00',currency:'USD',occurred_at:'2025-01-02T00:00:00Z',kind:'contribution'};
  const a=await (await post('/api/flows',f)).json();const b=await (await post('/api/flows',f)).json();assert.equal(a.id,b.id);
  assert.equal((await post('/api/flows',{...f,amount:'3000'})).status,400);
});
