import { decimal, sha256, units } from './engine.js';
import { readStore, transactStore } from './json-store.js';
import { xirr } from './engine.js';

const SCALE=100000000n;
const day=x=>new Date(x).toISOString().slice(0,10);
const mul=(a,b)=>a*b/SCALE;
const div=(a,b)=>{if(b<=0n)throw new Error('division requires positive denominator');return a*SCALE/b};
const sum=xs=>xs.reduce((a,b)=>a+b,0n);

function latestMark(observations,id,decisionAt){
 const cutoff=Date.parse(decisionAt);
 return observations.filter(o=>o.instrument_id===id&&o.available_at&&Date.parse(o.available_at)<=cutoff&&Date.parse(o.effective_at)<=cutoff)
  .sort((a,b)=>Date.parse(b.effective_at)-Date.parse(a.effective_at)||Date.parse(b.available_at)-Date.parse(a.available_at))[0]||null;
}
function metricXirr(flows){
 const result=xirr(flows.map(x=>({date:x.date,amount:x.amount})),{scan_steps:24000});
 return {...result,arithmetic:'numeric approximation; finite scan cannot prove global uniqueness'};
}
function maxDrawdown(values){
 if(values.length<2)return {status:'unavailable',value:null,reason:'at least two valuation points required'};
 let peak=-Infinity,worst=0;
 for(const row of values){const v=Number(row.value);if(!Number.isFinite(v))return {status:'unavailable',value:null,reason:'invalid valuation point'};peak=Math.max(peak,v);if(peak>0)worst=Math.min(worst,v/peak-1);}
 return {status:'approximate',value:worst,arithmetic:'numeric approximation'};
}
function calc(input,db){
 const {portfolio_id,strategy}=input;
 const portfolio=db.portfolios.find(x=>x.id===portfolio_id);if(!portfolio)throw new Error('unknown portfolio_id');
 const policy=input.market_policy||{};
 if(!Array.isArray(policy.sessions)||!policy.sessions.length)throw new Error('market_policy.sessions is required; provide the explicit allowed execution calendar');
 if(!policy.calendar_version)throw new Error('market_policy.calendar_version is required');
 if(!['buy_hold','dca','target_weight_rebalance','buy_only_target_weight'].includes(strategy))throw new Error('unsupported strategy');
 const weights=input.target_weights;
 if(!weights||typeof weights!=='object'||Array.isArray(weights)||!Object.keys(weights).length)throw new Error('target_weights map is required');
 const assets=Object.keys(weights).sort();
 const w=Object.fromEntries(assets.map(id=>[id,units(weights[id],`weight ${id}`)]));
 if(assets.some(id=>!db.instruments.some(i=>i.id===id)))throw new Error('unknown instrument in target_weights');
 if(assets.some(id=>db.instruments.find(i=>i.id===id).currency!==portfolio.reporting_currency))throw new Error('backtest currently requires all instrument currencies to match portfolio reporting currency; FX conversion is not silently assumed');
 if(sum(Object.values(w))!==SCALE)throw new Error('target_weights must sum exactly to 1');
 const sessions=[...new Set(policy.sessions.map(x=>new Date(x).toISOString()))].sort();
 const start=new Date(input.start_at).toISOString(),end=new Date(input.end_at).toISOString();
 if(Date.parse(start)>=Date.parse(end)||sessions.some(s=>Date.parse(s)<Date.parse(start)||Date.parse(s)>Date.parse(end)))throw new Error('invalid backtest window or session outside window');
 const fee=units(input.cost_policy?.fee_rate??'0','fee_rate');if(fee<0n||fee>=SCALE)throw new Error('fee_rate must be in [0,1)');
 const funding=(input.funding||[]).map((f,index)=>({idempotency_key:String(f.idempotency_key||`funding-${index}`),date:new Date(f.date).toISOString(),amount:units(f.amount,'funding amount')}));
 if(funding.some(x=>x.amount<=0n||Date.parse(x.date)<Date.parse(start)||Date.parse(x.date)>Date.parse(end)))throw new Error('funding must be positive and within the backtest window');
 const initial=units(input.initial_capital??'0','initial_capital');if(initial<0n)throw new Error('initial_capital cannot be negative');
 const cashFlows=[];if(initial>0n)cashFlows.push({date:start,amount:decimal(-initial),kind:'initial_capital'});
 for(const f of funding)cashFlows.push({date:f.date,amount:decimal(-f.amount),kind:'contribution',idempotency_key:f.idempotency_key});
 let cash=initial, qty=Object.fromEntries(assets.map(id=>[id,0n])), fundingIndex=0, initialInvested=false;
 const trades=[],curve=[],reasons=[];
 const decisionAtBySession=input.market_policy.decision_at_by_session||{};
 function quote(id,session){const decision=decisionAtBySession[session]||session;return latestMark(db.observations,id,decision);}
 function marked(session){let total=cash;const marks=[];for(const id of assets){const q=quote(id,session);if(!q)return {complete:false,missing:id,marks};const p=units(q.value,'price');if(p<=0n)return {complete:false,missing:id,marks};const value=mul(qty[id],p);total+=value;marks.push({instrument_id:id,price:q.value,price_observation_id:q.id,quantity:decimal(qty[id]),value:decimal(value)});}return {complete:true,total,marks};}
 function executeBuy(id,budget,session,reason){
   if(budget<=0n)return 0n;const q=quote(id,session);if(!q){reasons.push({session,instrument_id:id,reason:'no admissible point-in-time price'});return 0n;}
   const price=units(q.value,'price');if(price<=0n){reasons.push({session,instrument_id:id,reason:'non-positive price'});return 0n;}
   const qty=budget*SCALE/(price+mul(price,fee));if(qty<=0n){reasons.push({session,instrument_id:id,reason:'budget below minimum fractional unit'});return 0n;}
   const gross=mul(qty,price),commission=mul(gross,fee),spent=gross+commission;if(spent>cash)throw new Error('buy exceeds available cash');
   cash-=spent;qty[id]+=qty;trades.push({session,instrument_id:id,side:'buy',quantity:decimal(qty),price:q.value,gross:decimal(gross),fee:decimal(commission),cash_after:decimal(cash),reason,observation_id:q.id});return spent;
 }
 function executeSell(id,quantity,session,reason){
   if(quantity<=0n||quantity>qty[id])return 0n;const q=quote(id,session);if(!q){reasons.push({session,instrument_id:id,reason:'no admissible point-in-time price; sale skipped'});return 0n;}
   const price=units(q.value,'price'),gross=mul(quantity,price),commission=mul(gross,fee),proceeds=gross-commission;
   qty[id]-=quantity;cash+=proceeds;trades.push({session,instrument_id:id,side:'sell',quantity:decimal(quantity),price:q.value,gross:decimal(gross),fee:decimal(commission),cash_after:decimal(cash),reason,observation_id:q.id});return proceeds;
 }
 const flowsByDay=new Map();for(const f of funding)flowsByDay.set(day(f.date),(flowsByDay.get(day(f.date))||0n)+f.amount);
 for(const session of sessions){
   const sessionDay=day(session);let flowAtStart=0n;
   while(fundingIndex<funding.length&&Date.parse(funding[fundingIndex].date)<=Date.parse(session)){
     const f=funding[fundingIndex++];cash+=f.amount;flowAtStart+=f.amount;
   }
   if(session===sessions[0]&&initial>0n)flowAtStart+=initial;
   if(strategy==='buy_hold'&&!initialInvested){
     const budget=cash;let remaining=budget;
     for(const id of assets){const allocation=budget*w[id]/SCALE;const spent=executeBuy(id,id===assets.at(-1)?remaining:allocation,session,'initial buy-and-hold entry');remaining-=spent;}
     initialInvested=true;
   } else if(strategy==='dca'){
     const newFunding=flowAtStart-(session===sessions[0]?initial:0n);
     let budget=newFunding>0n?newFunding:0n;
     for(const id of assets){const allocation=budget*w[id]/SCALE;const spent=executeBuy(id,id===assets.at(-1)?budget:allocation,session,'scheduled DCA funding');budget-=spent;}
   } else if(strategy==='target_weight_rebalance'||strategy==='buy_only_target_weight'){
     const before=marked(session);
     if(!before.complete){reasons.push({session,reason:`rebalance skipped: missing mark for ${before.missing}`});}
     else {
       const total=before.total;
       if(strategy==='target_weight_rebalance'){
         for(const id of assets){const current=mul(qty[id],units(quote(id,session).value));const target=total*w[id]/SCALE;if(current>target)executeSell(id,div(current-target,units(quote(id,session).value)),session,'target-weight rebalance');}
       }
       // Spend available cash into underweights; Buy-Only never sells.
       for(const id of assets){const q=quote(id,session);if(!q)continue;const price=units(q.value),current=mul(qty[id],price),target=total*w[id]/SCALE,need=target>current?target-current:0n;const budget=need<cash?need:cash;executeBuy(id,budget,session,strategy==='buy_only_target_weight'?'buy-only underweight':'target-weight rebalance');}
     }
   } else if(strategy==='buy_hold'&&flowAtStart>0n){reasons.push({session,reason:'buy-and-hold keeps post-initial contributions as cash'});}
   const state=marked(session);
   if(!state.complete){curve.push({date:session,value:null,status:'unavailable',reason:`missing admissible price for ${state.missing}`});}
   else {
     const value=decimal(state.total);curve.push({date:session,value,status:'complete',cash:decimal(cash),positions:state.marks});
   }
 }
 if(fundingIndex<funding.length)for(const f of funding.slice(fundingIndex))reasons.push({date:f.date,reason:'funding occurred outside supplied execution sessions; retained as cash when its date is reached only if session exists'});
 const valid=curve.filter(x=>x.status==='complete');
 const final=valid.at(-1);
 if(final)cashFlows.push({date:final.date,amount:final.value,kind:'terminal_value'});
 let previous=null;const periods=[];
 for(const row of curve){if(row.status!=='complete'){previous=null;continue;}const flow=flowsByDay.get(day(row.date))||0n;if(previous)periods.push({start:Number(previous.value),end:Number(row.value),flow:Number(decimal(flow))});previous=row;}
 let twrIndex=1;let twrAvailable=periods.length>0;
 for(const p of periods){const base=p.start+p.flow;if(!(base>0)){twrAvailable=false;break;}twrIndex*=p.end/base;}
 const tWR=twrAvailable?{status:'approximate',value:twrIndex-1,method:'beginning-of-session external flow convention; numeric approximation'}:{status:'unavailable',value:null,reason:'insufficient complete valuation boundaries'};
 const qual=input.data_qualification||'unqualified';
 if(!['qualified','unqualified','revoked','insufficient'].includes(qual))throw new Error('invalid data_qualification');
 const inputFingerprint=sha256({input,observations:db.observations.filter(o=>assets.includes(o.instrument_id)).map(o=>({id:o.id,effective_at:o.effective_at,available_at:o.available_at,value:o.value,source:o.source,quality:o.quality}))});
 const result={strategy,window:{start,end},reporting_currency:portfolio.reporting_currency,initial_capital:decimal(initial),external_funding:funding.map(x=>({idempotency_key:x.idempotency_key,date:x.date,amount:decimal(x.amount)})),total_external_funding:decimal(initial+sum(funding.map(x=>x.amount))),cash:decimal(cash),positions:Object.fromEntries(Object.entries(qty).map(([id,q])=>[id,decimal(q)])),final_value:final?.value??null,final_valuation_status:final?'complete':'unavailable',fees:decimal(sum(trades.map(t=>units(t.fee)))),trade_count:trades.length,trades,curve,execution_reasons:reasons,metrics:{twr:tWR,xirr:metricXirr(cashFlows),max_drawdown:maxDrawdown(curve.filter(x=>x.value!==null))},methodology:{fees:'proportional fee_rate charged per simulated trade',calendar:`explicit supplied sessions; version ${policy.calendar_version}`,price:'latest effective mark available by decision time, never future-known',valuation:'single portfolio reporting currency only; FX is not inferred',execution:'simulated only; no broker or real execution'}};
 return {inputFingerprint,result,identity:{portfolio_id,strategy,window:{start,end},market_policy:policy,cost_policy:input.cost_policy||{},data_qualification:qual}};
}

export async function executeBacktest(input){
 const prepared=calc(input,await readStore());
 return transactStore(db=>{
   db.runs??=[];
   const runId=String(input.run_id||prepared.inputFingerprint);
   const existing=db.runs.find(x=>x.id===runId);
   if(existing){if(existing.input_fingerprint!==prepared.inputFingerprint)throw new Error('run_id already exists with different inputs; immutable artifact not overwritten');return existing;}
   const artifact={id:runId,input_fingerprint:prepared.inputFingerprint,identity:prepared.identity,result:prepared.result,calculation_status:'completed',data_qualification:prepared.identity.data_qualification,independent_acceptance:'not_reviewed',created_at:new Date().toISOString()};
   artifact.content_hash=sha256(artifact);
   db.runs.push(artifact);return artifact;
 });
}
