const SCALE = 100000000n;

/** Parse decimal text into fixed-scale integer units. Never accepts JS floats. */
export function units(value, field = 'amount') {
  if (typeof value !== 'string' && !(typeof value === 'number' && Number.isSafeInteger(value))) {
    throw new TypeError(`${field} must be a decimal string or safe integer; binary floats are not accepted`);
  }
  const text = String(value);
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d{1,8}))?$/.exec(text);
  if (!match) throw new TypeError(`${field} must have at most 8 decimal places`);
  const fraction = (match[3] || '').padEnd(8, '0');
  const result = BigInt(match[2]) * SCALE + BigInt(fraction || '0');
  return match[1] ? -result : result;
}

export function decimal(value) {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / SCALE;
  const fraction = (abs % SCALE).toString().padStart(8, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

export function add(values) { return values.reduce((sum, value) => sum + value, 0n); }

const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
};

export function sha256(value) {
  // Synchronous pure-JS SHA-256, so domain operations work in Node and serverless runtimes.
  const bytes = new TextEncoder().encode(typeof value === 'string' ? value : canonical(value));
  const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  const bitLength = bytes.length * 8;
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const data = new Uint8Array(paddedLength); data.set(bytes); data[bytes.length] = 0x80;
  const view = new DataView(data.buffer); view.setUint32(paddedLength - 4, bitLength >>> 0); view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
  let h = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const r = (x,n) => (x >>> n) | (x << (32-n));
  for (let offset=0; offset<paddedLength; offset+=64) {
    const w = new Uint32Array(64); for(let i=0;i<16;i++) w[i]=view.getUint32(offset+i*4);
    for(let i=16;i<64;i++){const a=w[i-15],b=w[i-2];w[i]=(w[i-16]+(r(a,7)^r(a,18)^(a>>>3))+w[i-7]+(r(b,17)^r(b,19)^(b>>>10)))>>>0;}
    let [a,b,c,d,e,f,g,hh]=h;
    for(let i=0;i<64;i++){const t1=(hh+(r(e,6)^r(e,11)^r(e,25))+((e&f)^(~e&g))+K[i]+w[i])>>>0;const t2=((r(a,2)^r(a,13)^r(a,22))+((a&b)^(a&c)^(b&c)))>>>0;hh=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;}
    h=h.map((x,i)=>(x+[a,b,c,d,e,f,g,hh][i])>>>0);
  }
  return h.map(x=>x.toString(16).padStart(8,'0')).join('');
}

/** Validates journal legs balance independently for every commodity. */
export function validateBalanced(event) {
  if (!Array.isArray(event.legs) || event.legs.length < 2) throw new Error('an event needs at least two journal legs');
  const totals = new Map();
  for (const leg of event.legs) {
    const commodity = String(leg.commodity || '').trim();
    if (!commodity) throw new Error('each journal leg needs a commodity');
    const amount = units(leg.amount, `leg ${commodity}`);
    totals.set(commodity, (totals.get(commodity) || 0n) + amount);
  }
  const unbalanced = [...totals].filter(([, amount]) => amount !== 0n);
  if (unbalanced.length) throw new Error(`unbalanced journal by commodity: ${unbalanced.map(([c,a]) => `${c}=${decimal(a)}`).join(', ')}`);
  return true;
}

/** Append-only event lifecycle with idempotent request keys; caller persists the returned state atomically. */
export function recordEvent(state, input) {
  const scope = input.scope;
  if (!['actual','plan','simulation'].includes(scope)) throw new Error('invalid accounting scope');
  if (!input.idempotency_key) throw new Error('idempotency_key required');
  const fingerprint = sha256({ ...input, status: undefined });
  const previous = state.events.find(e => e.scope === scope && e.idempotency_key === input.idempotency_key);
  if (previous) {
    if (previous.fingerprint !== fingerprint) throw new Error('idempotency key reused with different event');
    return { state, event: previous, duplicate: true };
  }
  const event = { id: sha256(`${scope}:${input.idempotency_key}`), scope, idempotency_key: input.idempotency_key,
    fingerprint, status: 'recorded', created_at: input.created_at, type: input.type, legs: input.legs, metadata: input.metadata || {} };
  const next = { ...state, events: [...state.events, event] };
  return { state: next, event, duplicate: false };
}

export function transitionEvent(state, id, action) {
  const events = state.events.map(event => {
    if (event.id !== id) return event;
    const allowed = { validate: ['recorded'], post: ['validated'], reject: ['recorded','validated'], review: ['recorded'] };
    if (!allowed[action]?.includes(event.status)) throw new Error(`cannot ${action} event from ${event.status}`);
    if (action === 'validate') { validateBalanced(event); return { ...event, status: 'validated' }; }
    if (action === 'post') return { ...event, status: 'posted', posted_at: new Date().toISOString() };
    if (action === 'reject') return { ...event, status: 'rejected' };
    return { ...event, status: 'review' };
  });
  if (!events.some(e => e.id === id)) throw new Error('unknown event');
  return { ...state, events };
}

export function controlProfit({ opening, closing, flows }) {
  if (!opening || !closing || opening.coverage !== 'complete' || closing.coverage !== 'complete') return { status:'unavailable', reason:'complete boundary valuations required', value:null };
  if (opening.currency !== closing.currency || flows.some(f=>f.currency!==opening.currency)) return { status:'unavailable', reason:'currency conversion missing', value:null };
  const netFlows=flows.reduce((s,f)=>s+(f.kind==='contribution'?units(f.amount):-units(f.amount)),0n);
  return { status:'exact_arithmetic_control', currency:opening.currency, value:decimal(units(closing.amount)-units(opening.amount)-netFlows), note:'Control identity only; not performance attribution.' };
}

export function twr(periods) {
  if (!periods.length) return { status:'unavailable', value:null, reason:'no boundary valuations' };
  let index=1;
  for (const p of periods) {
    if (p.start == null || p.end == null || p.flow_at_start == null) return { status:'unavailable', value:null, reason:'missing boundary valuation or flow timing' };
    const denominator=Number(p.start)+Number(p.flow_at_start);
    if (!(denominator>0) || !Number.isFinite(Number(p.end))) return { status:'unavailable', value:null, reason:'non-positive or invalid subperiod base' };
    index *= Number(p.end)/denominator;
  }
  return { status:'approximate_numeric', value:index-1, methodology:'linked subperiod returns; floating-point metric output' };
}

/** XIRR candidate search on a declared finite log-rate grid. One candidate is never called proven unique. */
export function xirr(flows, policy = {}) {
  const tolerance=policy.rate_tolerance ?? 1e-8;
  const low=policy.log_rate_min ?? Math.log(1e-6);
  const high=policy.log_rate_max ?? Math.log(1e6);
  const steps=policy.scan_steps ?? 20000;
  const rows=flows.map(f=>({t:(Date.parse(f.date)-Date.parse(flows[0]?.date))/86400000/365,c:Number(f.amount)}));
  if(rows.length<2 || !rows.some(x=>x.c<0) || !rows.some(x=>x.c>0)) return {status:'unavailable',value:null,reason:'cash flows need at least one positive and one negative amount'};
  const npv=x=>rows.reduce((s,f)=>s+f.c*Math.exp(-f.t*x),0);
  const roots=[]; let x0=low,y0=npv(x0);
  for(let i=1;i<=steps;i++){
    const x1=low+(high-low)*i/steps,y1=npv(x1);
    if(Number.isFinite(y0)&&Number.isFinite(y1)&&((y0<0&&y1>0)||(y0>0&&y1<0)||y1===0)){
      let a=x0,b=x1,fa=y0;
      for(let j=0;j<100&&b-a>tolerance;j++){const m=(a+b)/2,fm=npv(m);if(fm===0){a=b=m;break;}if((fa<0&&fm>0)||(fa>0&&fm<0))b=m;else{a=m;fa=fm;}}
      const rate=Math.exp((a+b)/2)-1;
      if(rate>-1 && !roots.some(r=>Math.abs(r-rate)<tolerance*4)) roots.push(rate);
    }
    x0=x1;y0=y1;
  }
  if(roots.length===0) return {status:'unavailable',value:null,reason:'no root found in configured search domain'};
  if(roots.length>1) return {status:'ambiguous',value:null,candidates:roots,search_domain:[Math.exp(low)-1,Math.exp(high)-1]};
  return {status:'candidate_not_proven_unique',value:roots[0],search_domain:[Math.exp(low)-1,Math.exp(high)-1],reason:'finite scan cannot prove global uniqueness'};
}

/** Point-in-time price lookup: only known-at observations are eligible. */
export function priceAsOf(observations, instrumentId, decisionAt) {
  const cutoff=Date.parse(decisionAt);
  const eligible=observations.filter(o=>o.instrument_id===instrumentId && o.available_at && Date.parse(o.available_at)<=cutoff && Date.parse(o.effective_at)<=cutoff).sort((a,b)=>Date.parse(b.effective_at)-Date.parse(a.effective_at));
  return eligible[0] || null;
}

export function runBuyOnly({ prices, contributions, instrument_id, fee_rate='0', initial_cash='0', decisionCutoff }) {
  const fee=Number(fee_rate); if(!Number.isFinite(fee)||fee<0||fee>=1) throw new Error('fee_rate must be in [0,1)');
  let cash=units(initial_cash), quantity=0n;
  const trace=[]; const allDates=[...new Set(contributions.map(x=>x.date))].sort();
  for(const date of allDates){
    const contribution=contributions.filter(x=>x.date===date).reduce((s,x)=>s+units(x.amount),0n);cash+=contribution;
    const decisionAt=decisionCutoff?.[date] || date;
    const quote=priceAsOf(prices,instrument_id,decisionAt);
    if(!quote){trace.push({date,action:'skipped',reason:'no point-in-time price',contribution:decimal(contribution)});continue;}
    const price=units(quote.value); if(price<=0n) {trace.push({date,action:'skipped',reason:'non-positive price'});continue;}
    // Integer quantity is modeled in 1e-8 units; multiplication uses BigInt and fee is deliberately decimal-string based.
    const feeUnits=units(fee_rate); const spendable=cash;
    const qty=(spendable*SCALE)/(price + (price*feeUnits/SCALE));
    if(qty<=0n){trace.push({date,action:'skipped',reason:'cash below one quantity unit'});continue;}
    const notional=qty*price/SCALE, feeAmount=notional*feeUnits/SCALE, total=notional+feeAmount;
    if(total>cash) throw new Error('internal budget invariant violated');
    quantity+=qty;cash-=total;
    trace.push({date,action:'buy',price:quote.value,quantity:decimal(qty),fee:decimal(feeAmount),observation_id:quote.id||null});
  }
  return {status:'calculated_unqualified',cash:decimal(cash),quantity:decimal(quantity),trace,execution_note:'Illustrative fractional-unit simulation only; exchange calendars, lot constraints, settlement, spread and source qualification are not implemented.'};
}

/** Content-addressed immutable research artifact, with completion separated from qualification. */
export function createRunArtifact(input, result) {
  const identity={portfolio_id:input.portfolio_id,scope:input.scope,strategy_version:input.strategy_version,data_manifest_hash:input.data_manifest_hash,window:input.window,policy:input.policy||{},seed:input.seed??null};
  const artifact={identity,identity_hash:sha256(identity),result,calculation_status:'completed',data_qualification:input.data_qualification||'unqualified',independent_acceptance:'not_reviewed'};
  artifact.content_hash=sha256(artifact);
  return Object.freeze(artifact);
}

export function appendQualification(history, artifact, status, reviewer) {
  if(!['qualified','rejected','revoked','unqualified'].includes(status)) throw new Error('invalid qualification status');
  if(!reviewer) throw new Error('reviewer required');
  const entry={artifact_hash:artifact.content_hash,status,reviewer,recorded_at:new Date().toISOString()};
  return [...history,entry];
}
