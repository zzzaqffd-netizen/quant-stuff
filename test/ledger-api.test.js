import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const dir=await mkdtemp(path.join(os.tmpdir(),'quant-ledger-'));
process.env.QUANT_STUFF_DB=path.join(dir,'state.json');
const {handle}=await import('../api/index.js');
const {readStore,transactStore}=await import('../lib/json-store.js');
const {createLedgerEvent,transitionLedgerEvent,reverseLedgerEvent,listLedgerEvents}=await import('../lib/ledger.js');
import { createServer } from 'node:http';
import { once } from 'node:events';
const server=createServer(handle);server.listen(0,'127.0.0.1');await once(server,'listening');
const base=`http://127.0.0.1:${server.address().port}`;
const post=async(path,payload)=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
test.after(async()=>{server.close();await once(server,'close');await rm(dir,{recursive:true,force:true})});

const deposit={scope:'actual',idempotency_key:'deposit-1',type:'contribution',occurred_at:'2025-01-01T00:00:00Z',legs:[{account:'cash',commodity:'USD',amount:'1000'},{account:'external_capital',commodity:'USD',amount:'-1000'}]};
test('ledger event lifecycle posts atomically and persists across reads',async()=>{
 let r=await post('/api/ledger/events',deposit);assert.equal(r.status,201);const event=await r.json();assert.equal(event.status,'recorded');
 assert.equal((await post(`/api/ledger/events/${event.id}/validate`,{})).status,201);assert.equal((await post(`/api/ledger/events/${event.id}/post`,{})).status,201);
 const list=await (await fetch(base+'/api/ledger/events?scope=actual')).json();assert.equal(list.length,1);assert.equal(list[0].status,'posted');assert.equal(list[0].transitions.length,2);
});
test('same idempotency request returns one event and conflicting reuse fails',async()=>{
 const a=await (await post('/api/ledger/events',deposit)).json(),b=await (await post('/api/ledger/events',deposit)).json();assert.equal(a.id,b.id);assert.equal((await post('/api/ledger/events',{...deposit,legs:[...deposit.legs.slice(0,1),{account:'external_capital',commodity:'USD',amount:'-999'}]})).status,400);
});
test('unbalanced event is rejected and leaves the journal unchanged',async()=>{
 const before=(await readStore()).ledger_events.length;const response=await post('/api/ledger/events',{...deposit,idempotency_key:'bad',legs:[{account:'cash',commodity:'BTC',amount:'1'},{account:'equity',commodity:'USD',amount:'-1'}]});assert.equal(response.status,400);assert.equal((await readStore()).ledger_events.length,before);
});
test('reversal appends an inverse event and preserves original',async()=>{
 const original=(await readStore()).ledger_events.find(x=>x.id=== (await (await post('/api/ledger/events',deposit)).json()).id);
 const result=await (await post(`/api/ledger/events/${original.id}/reversal`,{idempotency_key:'reverse-deposit-1',reason:'duplicate external record',occurred_at:'2025-01-02T00:00:00Z'})).json();
 assert.equal(result.status,'posted');assert.equal(result.reversal_of,original.id);const db=await readStore();assert.ok(db.ledger_events.find(x=>x.id===original.id));assert.equal(db.ledger_events.filter(x=>x.reversal_of===original.id).length,1);
 assert.equal((await post(`/api/ledger/events/${original.id}/reversal`,{idempotency_key:'reverse-again',reason:'second reversal'})).status,400);
});
test('simulation posting does not become an actual event',async()=>{
 const sim={...deposit,scope:'simulation',idempotency_key:'sim-1'};const created=await (await post('/api/ledger/events',sim)).json();await post(`/api/ledger/events/${created.id}/validate`,{});await post(`/api/ledger/events/${created.id}/post`,{});
 const all=await readStore();assert.equal(all.ledger_events.find(x=>x.id===created.id).scope,'simulation');assert.equal(listLedgerEvents(all,'actual').some(x=>x.id===created.id),false);
});
test('failed file transaction rolls back and later writes remain usable',async()=>{
 const before=await readFile(process.env.QUANT_STUFF_DB,'utf8');await assert.rejects(transactStore(db=>{db.ledger_events.push({id:'partial-write'});throw new Error('injected interruption')}),/injected interruption/);assert.equal(await readFile(process.env.QUANT_STUFF_DB,'utf8'),before);
 await transactStore(db=>{db.test_marker='committed'});assert.equal((await readStore()).test_marker,'committed');
});
test('concurrent file transactions serialize without lost updates',async()=>{
 await Promise.all(Array.from({length:12},(_,i)=>transactStore(db=>{db.counter=(db.counter||0)+1;db.last=i})));assert.equal((await readStore()).counter,12);
});
