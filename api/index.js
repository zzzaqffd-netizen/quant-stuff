import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { units, decimal } from '../lib/engine.js';
import { createSnapshot, reconcileSnapshots, valuePositionsInBase, previewCorporateAction } from '../lib/portfolio-tools.js';

const empty = () => ({ instruments: [], observations: [], portfolios: [], flows: [], valuations: [], snapshots: [], corporate_actions: [] });
const file = process.env.QUANT_STUFF_DB || path.join(process.cwd(), 'data', 'store.json');
let queue = Promise.resolve();
const hash = (value) => createHash('sha256').update(value).digest('hex');
async function load() {
  try { const data = JSON.parse(await readFile(file, 'utf8')); for (const [k,v] of Object.entries(empty())) data[k] ??= v; return data; }
  catch (error) { if (error.code === 'ENOENT') return empty(); throw error; }
}
async function save(db) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(db, null, 2)); await rename(tmp, file);
}
async function mutate(fn) {
  const run = queue.then(async () => { const db = await load(); const result = await fn(db); await save(db); return result; });
  queue = run.catch(() => {}); return run;
}
const text = (value, field) => { if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} is required`); return value.trim(); };
const timestamp = (value, field) => { if (typeof value !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) throw new Error(`${field} must be an ISO timestamp with timezone`); return new Date(value).toISOString(); };
const json = (res, status, value) => { res.statusCode=status; res.setHeader('content-type','application/json; charset=utf-8'); res.setHeader('cache-control','no-store'); res.end(JSON.stringify(value)); };
async function body(req) { let raw=''; for await (const chunk of req) { raw+=chunk; if(raw.length>1_000_000) throw new Error('request too large'); } const value=JSON.parse(raw||'{}'); if(!value||typeof value!=='object'||Array.isArray(value)) throw new Error('JSON object required'); return value; }

export async function handle(req,res) {
  try {
    const url=new URL(req.url,'http://localhost'), route=url.pathname;
    if(req.method==='GET'&&route==='/api/health') return json(res,200,{status:'ok',mode:'local-only',trading_enabled:false,broker_credentials:false});
    if(req.method==='GET') {
      const db=await load();
      if(route==='/api/instruments') return json(res,200,db.instruments);
      if(route==='/api/portfolios') return json(res,200,db.portfolios);
      if(route==='/api/snapshots') return json(res,200,db.snapshots);
      if(route==='/api/corporate-actions') return json(res,200,db.corporate_actions);
      if(route==='/api/observations/as-of') {
        const decision=timestamp(url.searchParams.get('decision_at'),'decision_at'), id=url.searchParams.get('instrument_id');
        return json(res,200,db.observations.filter(x=>x.instrument_id===id&&x.available_at&&x.available_at<=decision).sort((a,b)=>a.effective_at.localeCompare(b.effective_at)));
      }
      return json(res,404,{error:'not found'});
    }
    if(req.method!=='POST') return json(res,405,{error:'method not allowed'});
    const input=await body(req);
    if(route==='/api/reconciliations') {
      const db=await load(); const expected=db.snapshots.find(x=>x.id===input.expected_snapshot_id), observed=db.snapshots.find(x=>x.id===input.observed_snapshot_id);
      if(!expected||!observed) throw new Error('unknown snapshot id');
      return json(res,200,reconcileSnapshots(expected,observed));
    }
    if(route==='/api/valuations/base') {
      const db=await load();
      if(!db.portfolios.some(p=>p.id===input.portfolio_id)) throw new Error('unknown portfolio_id');
      return json(res,200,valuePositionsInBase({positions:input.positions,instruments:db.instruments,observations:db.observations,as_of:input.as_of,base_currency:input.base_currency}));
    }
    if(route==='/api/corporate-actions/preview') return json(res,200,previewCorporateAction({action:input.action,positions:input.positions||[]}));
    const result=await mutate(db=>{
      if(route==='/api/instruments') {
        const kind=text(input.kind,'kind'),symbol=text(input.symbol,'symbol').toUpperCase(),currency=text(input.currency,'currency').toUpperCase();
        const fields={crypto_spot:['network','asset'],equity:['issuer','share_class','exchange','listing_currency'],etf:['issuer','share_class','exchange','listing_currency'],cash:['currency_code'],fx_pair:['base','quote']}[kind];
        if(!fields) throw new Error('unsupported instrument kind');
        const identity=Object.fromEntries(fields.map(k=>[k,text(input[k],k)]));
        const id=hash(`${kind}:${JSON.stringify(identity)}`);let item=db.instruments.find(x=>x.id===id);
        if(!item){item={id,kind,symbol,identity,currency};db.instruments.push(item);}return item;
      }
      if(route==='/api/observations') {
        const instrument_id=text(input.instrument_id,'instrument_id');if(!db.instruments.some(x=>x.id===instrument_id))throw new Error('unknown instrument_id');
        const value=decimal(units(input.value,'value'));
        const item={id:hash(JSON.stringify(input)),instrument_id,value,unit:text(input.unit,'unit'),effective_at:timestamp(input.effective_at,'effective_at'),available_at:input.available_at==null?null:timestamp(input.available_at,'available_at'),recorded_at:new Date().toISOString(),source:text(input.source,'source'),rights:text(input.rights,'rights'),source_version:text(input.source_version,'source_version'),quality:input.quality||'unqualified'};
        if(!db.observations.some(x=>x.id===item.id))db.observations.push(item);return item;
      }
      if(route==='/api/portfolios') {
        const name=text(input.name,'name'),reporting_currency=text(input.reporting_currency,'reporting_currency').toUpperCase();
        const item={id:hash(`${name}:${reporting_currency}:${Date.now()}:${Math.random()}`),name,reporting_currency};db.portfolios.push(item);return item;
      }
      if(route==='/api/flows') {
        const portfolio_id=text(input.portfolio_id,'portfolio_id');if(!db.portfolios.some(x=>x.id===portfolio_id))throw new Error('unknown portfolio_id');
        const idempotency_key=text(input.idempotency_key,'idempotency_key'),amount=decimal(units(input.amount,'amount'));
        if(units(amount)<=0n)throw new Error('flow amount must be positive');if(!['contribution','withdrawal'].includes(input.kind))throw new Error('kind must be contribution or withdrawal');
        const item={id:hash(`${portfolio_id}:${idempotency_key}`),portfolio_id,idempotency_key,amount,currency:text(input.currency,'currency').toUpperCase(),occurred_at:timestamp(input.occurred_at,'occurred_at'),kind:input.kind};
        const previous=db.flows.find(x=>x.portfolio_id===portfolio_id&&x.idempotency_key===idempotency_key);
        if(previous&&JSON.stringify(previous)!==JSON.stringify(item))throw new Error('idempotency key already used with different input');if(!previous)db.flows.push(item);return previous||item;
      }
      if(route==='/api/valuations') {
        const portfolio_id=text(input.portfolio_id,'portfolio_id');if(!db.portfolios.some(x=>x.id===portfolio_id))throw new Error('unknown portfolio_id');
        if(!['complete','partial','unavailable'].includes(input.coverage))throw new Error('invalid coverage');
        if(input.coverage==='complete'&&input.amount==null)throw new Error('complete valuation requires amount');if(input.coverage==='unavailable'&&input.amount!=null)throw new Error('unavailable valuation cannot assert an amount');
        const item={id:hash(JSON.stringify(input)),portfolio_id,amount:input.amount==null?null:decimal(units(input.amount,'amount')),currency:text(input.currency,'currency').toUpperCase(),as_of:timestamp(input.as_of,'as_of'),coverage:input.coverage,provenance:input.provenance||[]};
        if(!db.valuations.some(x=>x.id===item.id))db.valuations.push(item);return item;
      }
      if(route==='/api/snapshots') {
        const portfolio_id=text(input.portfolio_id,'portfolio_id');if(!db.portfolios.some(x=>x.id===portfolio_id))throw new Error('unknown portfolio_id');
        const item=createSnapshot(input);
        for(const row of item.positions)if(!db.instruments.some(x=>x.id===row.instrument_id))throw new Error(`unknown instrument_id ${row.instrument_id}`);
        const previous=db.snapshots.find(x=>x.portfolio_id===portfolio_id&&x.snapshot_key===item.snapshot_key);
        if(previous&&previous.id!==item.id)throw new Error('snapshot_key already used with different snapshot content');if(!previous)db.snapshots.push(item);return previous||item;
      }
      if(route==='/api/corporate-actions') {
        const plan=previewCorporateAction({action:input.action,positions:input.positions||[]});
        const previous=db.corporate_actions.find(x=>x.action.idempotency_key===plan.action.idempotency_key);
        if(previous&&previous.id!==plan.id)throw new Error('idempotency key already used with different corporate action');if(!previous)db.corporate_actions.push(plan);return previous||plan;
      }
      throw new Error('not found');
    });
    return json(res,201,result);
  } catch(error) {
    const status=error.message==='not found'?404:error.message==='request too large'?413:400;
    return json(res,status,{error:error.message||'bad request'});
  }
}
export default handle;
