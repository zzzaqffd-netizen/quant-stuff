import { decimal, sha256, units, validateBalanced } from './engine.js';
import { buildBuyPosting, buildDividendPosting } from './accounting.js';

const text = (value, field) => { if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${field} is required`); return value.trim(); };
const timestamp = (value, field) => { const raw=text(value,field); if(!/[zZ]|[+-]\d\d:\d\d$/.test(raw)||!Number.isFinite(Date.parse(raw))) throw new TypeError(`${field} must be an ISO timestamp with timezone`); return new Date(raw).toISOString(); };
const positive = (value, field, allowZero=false) => { const n=units(value,field); if(allowZero?n<0n:n<=0n) throw new RangeError(`${field} must be ${allowZero?'non-negative':'positive'}`); return n; };
const ratio = (numerator, denominator) => { const n=positive(numerator,'ratio_numerator'); const d=positive(denominator,'ratio_denominator'); if(n<=0n||d<=0n) throw new RangeError('ratio values must be positive'); return {n,d}; };
const instrument = (value) => text(value,'instrument_id');
const account = (value) => text(value,'account_id');
const replayCheck = (state, account_id, idempotency_key, fingerprint) => {
  const previous=(state.events||[]).find(e=>e.account_id===account_id&&e.idempotency_key===idempotency_key);
  if(previous){ if(previous.fingerprint!==fingerprint) throw new Error('idempotency key already used with different transaction'); return {duplicate:true,event:previous,state}; }
  return {duplicate:false};
};
const journal = (lines) => { validateBalanced({legs:lines.map(l=>({commodity:l.currency,amount:decimal(units(l.debit)-units(l.credit))}))}); return lines; };

export function postCorporateAction(state, tx) {
  const account_id=account(tx.account_id); const source_instrument=instrument(tx.instrument_id); const idempotency_key=text(tx.idempotency_key,'idempotency_key');
  const effective_at=timestamp(tx.effective_at,'effective_at'); const action=text(tx.action,'action').toLower, splitRatio=tx.ratio_numerator==null?null:ratio(tx.ratio_numerator,tx.ratio_denominator);
  if(!['dividend','split','reverse_split','spinoff','cash_in_lieu'].includes(action)) throw new TypeError('unsupported corporate action');
  const canonical={account_id,source_instrument,idempotency_key,effective_at,action};
  let event;
  if(action==='split'||action==='reverse_split'){
    if(!splitRatio) throw new TypeError('ratio_numerator and ratio_denominator are required');
    const fingerprint=sha256({...canonical,ratio_numerator:decimal(splitRatio.n),ratio_denominator:decimal(splitRatio.d)});
    const prior=replayCheck(state,account_id,idempotency_key,fingerprint); if(prior.duplicate)return prior;
    event={id:sha256(`${account_id}:${idempotency_key}`),account_id,instrument_id:source_instrument,idempotency_key,fingerprint,type:'corporate_action',action,effective_at,occurred_at:effective_at,ratio_numerator:decimal(splitRatio.n),ratio_denominator:decimal(splitRatio.d),journal:[{account:`memo:${action}:${account_id}:${source_instrument}`,currency:'USD',debit:'0',credit:'0'},{account:`memo:${action}:offset:${account_id}:${source_instrument}`,currency:'USD',debit:'0',credit:'0'}],status:'posted',posted_at:new Date().toISOString()};
  } else if(action==='spinoff'){
    const distributed_instrument=instrument(tx.distributed_instrument_id); const allocation=tx.allocation??{};
    const ratio_numerator=positive(allocation.ratio_numerator,'ratio_numerator'); const ratio_denominator=positive(allocation.ratio_denominator,'ratio_denominator');
    const basis_fraction=tx.basis_fraction==null?null:positive(tx.basis_fraction,'basis_fraction');
    if(basis_fraction&&basis_fraction>100000000n) throw new RangeError('basis_fraction must be a fraction with scale 1e8 and not exceed 1');
    const fingerprint=sha256({...canonical,distributed_instrument,ratio_numerator:decimal(ratio_numerator),ratio_denominator:decimal(ratio_denominator),basis_fraction:basis_fraction==null?null:decimal(basis_fraction)});
    const prior=replayCheck(state,account_id,idempotency_key,fingerprint); if(prior.duplicate)return prior;
    event={id:sha256(`${account_id}:${idempotency_key}`),account_id,instrument_id:source_instrument,distributed_instrument,idempotency_key,fingerprint,type:'corporate_action',action,effective_at,occurred_at:effective_at,ratio_numerator:decimal(ratio_numerator),ratio_denominator:decimal(ratio_denominator),basis_fraction:basis_fraction==null?null:decimal(basis_fraction),journal:[{account:`memo:spinoff:${account_id}:${source_instrument}`,currency:'USD',debit:'0',credit:'0'}],status:'posted',posted_at:new Date().toISOString()};
  } else if(action==='cash_in_lieu'){
    const code=text(tx.currency,'currency').toUpperCase(); if(!/^[A-Z][A-Z0-9]{2,11}$/.test(code)) throw new TypeError('currency is invalid');
    const amount=positive(tx.amount,'amount'); const relates_to=text(tx.related_action_id,'related_action_id');
    const withholding=positive(tx.withholding_tax??'0','withholding_tax',true); if(withholding>amount) throw new RangeError('withholding_tax cannot exceed amount');
    const net=amount-withholding;
    const fingerprint=sha256({...canonical,amount:decimal(amount),withholding_tax:decimal(withholding),currency:code,related_action_id:relates_to});
    const prior=replayCheck(state,account_id,idempotency_key,fingerprint); if(prior.duplicate)return prior;
    event={id:sha256(`${account_id}:${idempotency_key}`),account_id,instrument_id:source_instrument,idempotency_key,fingerprint,type:'corporate_action',action,effective_at,occurred_at:effective_at,currency:code,amount:decimal(amount),withholding_tax:decimal(withholding),net_amount:decimal(net),related_action_id:relates_to,journal:journal([{account:`cash:${account_id}`,currency:code,debit:decimal(net),credit:'0'},{account:`withholding_tax_expense:${account_id}`,currency:code,debit:decimal(withholding),credit:'0'},{account:`corporate_action_income:${account_id}:${source_instrument}`,currency:code,debit:'0',credit:decimal(amount)}]),status:'posted',posted_at:new Date().toISOString()};
  } else {
    const posting=buildDividendPosting({...tx,type:'dividend',instrument_id:source_instrument});
    const fingerprint=sha256({...canonical,currency:posting.currency,gross_amount:posting.gross_amount,withholding_tax:posting.withholding_tax});
    const prior=replayCheck(state,account_id,idempotency_key,fingerprint); if(prior.duplicate)return prior;
    event={...posting,id:sha256(`${account_id}:${idempotency_key}`),fingerprint,type:'corporate_action',action:'dividend',corporate_action_group:'dividend',status:'posted',posted_at:new Date().toISOString()};
  }
  return {state:{...state,events:[...(state.events||[]),event]},event,duplicate:false};
}

export function projectCorporateLotChanges(events) {
  const lots=new Map();
  for(const event of events||[]){
    if(event.type==='buy'&&event.lot_id){lots.set(event.lot_id,{lot_id:event.lot_id,account_id:event.account_id,instrument_id:event.instrument_id,acquired_at:event.occurred_at,remaining_quantity:units(event.quantity),remaining_basis:units(event.cost_basis),currency:event.currency,children:[]});}
    if(event.type==='sell')for(const allocation of event.lot_allocations||[]) {const lot=lots.get(allocation.lot_id);if(!lot)throw new Error('unknown tax lot');lot.remaining_quantity-=units(allocation.quantity);lot.remaining_basis-=units(allocation.cost_basis);}
    if(event.type==='corporate_action'&&(event.action==='split'||event.action==='reverse_split')) {const n=units(event.ratio_numerator),d=units(event.ratio_denominator);for(const lot of lots.values()){if(lot.account_id!==event.account_id||lot.instrument_id!==event.instrument_id||lot.currency&&false)continue;lot.remaining_quantity=lot.remaining_quantity*n/d/100000000n;lot.remaining_basis=lot.remaining_basis;}}
  }
  return [...lots.values()].filter(l=>l.remaining_quantity>0n);
}
