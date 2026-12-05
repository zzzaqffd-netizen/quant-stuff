import { createHash } from 'node:crypto';
import { units, decimal } from './engine.js';

const hash=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value,Object.keys(value||{}).sort())).digest('hex');
const allowedScopes=new Set(['actual','plan','simulation']);

export function validateJournalEvent(input) {
  if(!allowedScopes.has(input.scope)) throw new Error('scope must be actual, plan, or simulation');
  if(typeof input.idempotency_key!=='string'||!input.idempotency_key.trim()) throw new Error('idempotency_key is required');
  if(typeof input.type!=='string'||!input.type.trim()) throw new Error('type is required');
  if(typeof input.occurred_at!=='string'||!Number.isFinite(Date.parse(input.occurred_at))) throw new Error('occurred_at must be a valid timestamp');
  if(!Array.isArray(input.legs)||input.legs.length<2) throw new Error('at least two journal legs are required');
  const totals=new Map();
  const legs=input.legs.map((leg,index)=>{
    const account=String(leg.account||'').trim(),commodity=String(leg.commodity||'').trim().toUpperCase();
    if(!account||!commodity) throw new Error(`leg ${index+1} requires account and commodity`);
    const amount=units(leg.amount,`leg ${index+1} amount`);
    totals.set(commodity,(totals.get(commodity)||0n)+amount);
    return {account,commodity,amount:decimal(amount),memo:leg.memo==null?null:String(leg.memo)};
  });
  const unbalanced=[...totals].filter(([,amount])=>amount!==0n);
  if(unbalanced.length) throw new Error(`journal must balance per commodity: ${unbalanced.map(([c,a])=>`${c}=${decimal(a)}`).join(', ')}`);
  return {scope:input.scope,idempotency_key:input.idempotency_key.trim(),type:input.type.trim(),occurred_at:new Date(input.occurred_at).toISOString(),legs,metadata:input.metadata||{},reversal_of:input.reversal_of||null};
}

const latestStatus=(db,id)=>db.ledger_transitions.filter(x=>x.event_id===id).at(-1)?.status||'recorded';
export function listLedgerEvents(db, scope=null) {
  return db.ledger_events.filter(e=>!scope||e.scope===scope).map(e=>({...e,status:latestStatus(db,e.id),transitions:db.ledger_transitions.filter(t=>t.event_id===e.id)}));
}

export function createLedgerEvent(db,input) {
  const normalized=validateJournalEvent(input);
  const fingerprint=hash(normalized);
  const existing=db.ledger_events.find(e=>e.scope===normalized.scope&&e.idempotency_key===normalized.idempotency_key);
  if(existing) {
    if(existing.fingerprint!==fingerprint) throw new Error('idempotency key reused with different transaction');
    return {...existing,status:latestStatus(db,existing.id),duplicate:true};
  }
  const id=hash(`${normalized.scope}:${normalized.idempotency_key}`);
  const event={id,...normalized,fingerprint,recorded_at:new Date().toISOString()};
  db.ledger_events.push(event);
  return {...event,status:'recorded',duplicate:false};
}

export function transitionLedgerEvent(db,id,action,metadata={}) {
  const event=db.ledger_events.find(x=>x.id===id);
  if(!event) throw new Error('unknown ledger event');
  const status=latestStatus(db,id);
  const next={validate:{from:['recorded'],to:'validated'},post:{from:['validated'],to:'posted'},review:{from:['recorded','validated'],to:'review'},reject:{from:['recorded','validated','review'],to:'rejected'}}[action];
  if(!next||!next.from.includes(status)) throw new Error(`cannot ${action} event from ${status}`);
  if(action==='post') {
    if(event.scope==='simulation'&&db.ledger_events.some(x=>x.id===event.id&&x.scope==='actual')) throw new Error('scope isolation violation');
    if(event.reversal_of) {
      const original=db.ledger_events.find(x=>x.id===event.reversal_of);
      if(!original||latestStatus(db,original.id)!=='posted') throw new Error('reversal target must be posted');
      if(db.ledger_events.some(x=>x.reversal_of===original.id&&latestStatus(db,x.id)==='posted')) throw new Error('event has already been reversed');
    }
  }
  const transition={id:hash(`${id}:${db.ledger_transitions.length}:${action}`),event_id:id,action,status:next.to,metadata,created_at:new Date().toISOString()};
  db.ledger_transitions.push(transition);
  return {...event,status:next.to,transition};
}

/** Append a balanced inverse event. Original entries remain immutable and visible. */
export function reverseLedgerEvent(db,id,{idempotency_key,reason,occurred_at=new Date().toISOString()}={}) {
  const original=db.ledger_events.find(x=>x.id===id);
  if(!original) throw new Error('unknown ledger event');
  if(latestStatus(db,id)!=='posted') throw new Error('only a posted event can be reversed');
  if(db.ledger_events.some(x=>x.reversal_of===id&&latestStatus(db,x.id)==='posted')) throw new Error('event has already been reversed');
  if(typeof reason!=='string'||!reason.trim()) throw new Error('reversal reason is required');
  const reversal=createLedgerEvent(db,{scope:original.scope,idempotency_key,type:'reversal',occurred_at,reversal_of:id,metadata:{reason:reason.trim()},legs:original.legs.map(leg=>({...leg,amount:decimal(-units(leg.amount))}))});
  if(!reversal.duplicate) {
    transitionLedgerEvent(db,reversal.id,'validate',{reason:reason.trim()});
    transitionLedgerEvent(db,reversal.id,'post',{reason:reason.trim(),reversal_of:id});
  }
  return {...reversal,status:latestStatus(db,reversal.id),reversal_of:id,reason:reason.trim()};
}
