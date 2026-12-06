import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { units, decimal } from '../lib/engine.js';
import { executeBacktest } from '../lib/backtest.js';
import { readStore, transactStore } from '../lib/json-store.js';

test('backtest rejects missing explicit market calendar',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'bt-'));const old=process.env.QUANT_STUFF_DB;process.env.QUANT_STUFF_DB=path.join(dir,'db.json');
 try{await assert.rejects(executeBacktest({portfolio_id:'p',strategy:'dca'}),/sessions is required/)}finally{if(old===undefined)delete process.env.QUANT_STUFF_DB;else process.env.QUANT_STUFF_DB=old;await rm(dir,{recursive:true,force:true})}
});
test('backtest persists deterministic DCA result, fees, curve and immutable identity',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'bt-'));const old=process.env.QUANT_STUFF_DB;process.env.QUANT_STUFF_DB=path.join(dir,'db.json');
 try{
  const instrument={id:'asset-a',kind:'equity',symbol:'AAA',currency:'USD'};
  await transactStore(db=>{db.portfolios.push({id:'p',name:'P',reporting_currency:'USD'});db.instruments.push(instrument);for(const [date,value] of [['2025-01-02','10'],['2025-01-03','11']])db.observations.push({id:`q-${date}`,instrument_id:'asset-a',value,unit:'USD/share',effective_at:`${date}T15:00:00Z`,available_at:`${date}T15:00:00Z`,source:'test',quality:'unqualified'});});
  const input={portfolio_id:'p',strategy:'dca',target_weights:{'asset-a':'1'},initial_capital:'0',funding:[{idempotency_key:'f1',date:'2025-01-02T15:00:00Z',amount:'100'},{idempotency_key:'f2',date:'2025-01-03T15:00:00Z',amount:'100'}],start_at:'2025-01-01T00:00:00Z',end_at:'2025-01-04T00:00:00Z',market_policy:{calendar_version:'test-v1',sessions:['2025-01-02T15:00:00Z','2025-01-03T15:00:00Z']},cost_policy:{fee_rate:'0.01'},data_qualification:'unqualified'};
  const a=await executeBacktest(input),b=await executeBacktest(input);assert.equal(a.id,b.id);assert.equal(a.content_hash,b.content_hash);assert.equal(a.calculation_status,'completed');assert.equal(a.data_qualification,'unqualified');assert.equal(a.result.trade_count,2);assert.equal(a.result.trades[0].fee,'1');assert.equal(a.result.curve.length,2);assert.ok(units(a.result.cash)>=0n);assert.equal((await readStore()).runs.length,1);
 }finally{if(old===undefined)delete process.env.QUANT_STUFF_DB;else process.env.QUANT_STUFF_DB=old;await rm(dir,{recursive:true,force:true})}
});
test('deterministic run id cannot be overwritten by changed input',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'bt-'));const old=process.env.QUANT_STUFF_DB;process.env.QUANT_STUFF_DB=path.join(dir,'db.json');
 try{await transactStore(db=>{db.portfolios.push({id:'p',reporting_currency:'USD'});db.instruments.push({id:'a',kind:'equity',currency:'USD'})});const base={portfolio_id:'p',strategy:'buy_hold',target_weights:{a:'1'},run_id:'fixed',start_at:'2025-01-01T00:00:00Z',end_at:'2025-01-03T00:00:00Z',market_policy:{calendar_version:'v1',sessions:['2025-01-02T00:00:00Z']}};await executeBacktest(base);await assert.rejects(executeBacktest({...base,cost_policy:{fee_rate:'0.01'}}),/immutable artifact not overwritten/)}finally{if(old===undefined)delete process.env.QUANT_STUFF_DB;else process.env.QUANT_STUFF_DB=old;await rm(dir,{recursive:true,force:true})}
});
