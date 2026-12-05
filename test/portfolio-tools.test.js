import test from 'node:test';
import assert from 'node:assert/strict';
import { createSnapshot, reconcileSnapshots, valuePositionsInBase, previewCorporateAction } from '../lib/portfolio-tools.js';

const base = {portfolio_id:'p',kind:'ledger',as_of:'2025-01-01T00:00:00Z',source:'local ledger',snapshot_key:'s1',positions:[{instrument_id:'btc',quantity:'1.25'}],cash:[{currency:'USD',amount:'100'}]};
test('snapshot reconciliation reports differences without balancing entries',()=>{
 const expected=createSnapshot(base),observed=createSnapshot({...base,kind:'external',source:'statement',snapshot_key:'s2',as_of:'2025-01-02T00:00:00Z',positions:[{instrument_id:'btc',quantity:'1.20'}],cash:[{currency:'USD',amount:'100'}]});
 const result=reconcileSnapshots(expected,observed);assert.equal(result.status,'discrepancy');assert.equal(result.differences.find(x=>x.kind==='position').difference,'-0.05');assert.match(result.note,/not journal entries/);
});
test('base valuation requires known-at price and direct FX, partial is not total',()=>{
 const instruments=[{id:'a',kind:'equity',symbol:'A',currency:'EUR'},{id:'fx',kind:'fx_pair',symbol:'EURUSD',currency:'USD',identity:{base:'EUR',quote:'USD'}}];
 const observations=[{id:'p',instrument_id:'a',value:'10',unit:'EUR/share',effective_at:'2025-01-01T00:00:00Z',available_at:'2025-01-02T00:00:00Z',quality:'unqualified'},{id:'fx1',instrument_id:'fx',value:'1.1',unit:'USD/EUR',effective_at:'2025-01-01T00:00:00Z',available_at:'2025-01-02T00:00:00Z'}];
 const result=valuePositionsInBase({positions:[{instrument_id:'a',quantity:'2'},{instrument_id:'missing',quantity:'1'}],instruments,observations,as_of:'2025-01-03T00:00:00Z',base_currency:'USD'});
 assert.equal(result.coverage,'partial');assert.equal(result.amount,null);assert.equal(result.amount_is_total,false);assert.equal(result.components[0].status,'valued');assert.equal(result.components[1].reason,'unknown instrument');
 const full=valuePositionsInBase({positions:[{instrument_id:'a',quantity:'2'}],instruments,observations,as_of:'2025-01-03T00:00:00Z',base_currency:'USD'});assert.equal(full.amount,'22');assert.equal(full.coverage,'complete');
});
test('unknown point-in-time availability never qualifies base valuation',()=>{
 const result=valuePositionsInBase({positions:[{instrument_id:'a',quantity:'1'}],instruments:[{id:'a',kind:'equity',symbol:'A',currency:'USD'}],observations:[],as_of:'2025-01-03T00:00:00Z',base_currency:'USD'});assert.equal(result.amount,null);assert.equal(result.coverage,'unavailable');
});
test('split action proposal is balanced and not posted',()=>{
 const action=previewCorporateAction({action:{type:'split',instrument_id:'a',ratio_numerator:'2',ratio_denominator:'1',effective_at:'2025-01-01T00:00:00Z',available_at:null,idempotency_key:'split-1'},positions:[{instrument_id:'a',quantity:'3'}]});
 assert.equal(action.proposal.new_quantity,'6');assert.equal(action.accounting_posted,false);assert.equal(action.point_in_time_eligible,false);
});
test('dividend accrual distinguishes receivable from payment and re-investment',()=>{
 const result=previewCorporateAction({action:{type:'cash_dividend',instrument_id:'a',amount_per_unit:'0.5',currency:'USD',effective_at:'2025-01-01T00:00:00Z',available_at:'2025-01-02T00:00:00Z',idempotency_key:'div-1'},positions:[{instrument_id:'a',quantity:'10'}]});
 assert.equal(result.proposal.entitlement,'5');assert.equal(result.proposal.legs[0].account,'dividend_receivable');assert.match(result.proposal.note,/separate event/);
});
test('spin-off records child quantity and leaves basis allocation unresolved',()=>{
 const result=previewCorporateAction({action:{type:'spin_off',instrument_id:'parent',child_instrument_id:'child',child_units_per_parent:'0.25',effective_at:'2025-01-01T00:00:00Z',idempotency_key:'spinoff-1'},positions:[{instrument_id:'parent',quantity:'4'}]});
 assert.equal(result.proposal.child_quantity,'1');assert.equal(result.proposal.basis_allocation,'unresolved');
});
