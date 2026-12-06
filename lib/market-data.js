import { createHash } from 'node:crypto';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const text = (value, field) => { if(typeof value!=='string'||!value.trim()) throw new TypeError(`${field} is required`); return value.trim(); };
const dateTime = (value, field) => { const raw=text(value,field); if(!/[zZ]|[+-]\d\d:\d\d$/.test(raw)||!Number.isFinite(Date.parse(raw))) throw new TypeError(`${field} must be an ISO timestamp with timezone`); return new Date(raw).toISOString(); };
const dec = (value, field) => { if(!(typeof value==='string'||Number.isSafeInteger(value))||! /^-?(?:0|[1-9]\d*)(?:\.\d{1,8})?$/.test(String(value))) throw new TypeError(`${field} must be a decimal string with at most 8 decimal places`); return String(value); };
const currency = (value, field) => { const out=text(value,field).toUpperCase(); if(!/^[A-Z][A-Z0-9]{2,11}$/.test(out)) throw new TypeError(`${field} must be a currency or asset code`); return out; };
const assetClass = (value) => { if(!['BTC','ETH','ETF','FX'].includes(value)) throw new TypeError('asset_class must be BTC, ETH, ETF, or FX'); return value; };
const safeUri = (value, field) => { const raw=text(value,field); let u; try{u=new URL(raw)}catch{throw new TypeError(`${field} must be an HTTPS URL or evidence identifier`)} if(u.protocol!=='https:'&&!/^(license|contract|ticket):[A-Za-z0-9._/-]+$/.test(raw)) throw new TypeError(`${field} must be HTTPS or an evidence identifier`); return raw; };

export function validateProvider(input) {
  const provider_id=text(input.provider_id,'provider_id');
  const provider_name=text(input.provider_name,'provider_name');
  const license_status=input.license_status||'unknown';
  if(!['unknown','documented','confirmed','restricted','expired'].includes(license_status)) throw new TypeError('invalid license_status');
  const uses=input.permitted_uses;
  if(!Array.isArray(uses)||!uses.length||uses.some(x=>!['internal_research','display','redistribution','commercial','backtesting'].includes(x))) throw new TypeError('permitted_uses must list allowed use categories');
  const assets=input.asset_classes;
  if(!Array.isArray(assets)||!assets.length||assets.some(x=>!['BTC','ETH','ETF','FX'].includes(x))) throw new TypeError('asset_classes must include supported asset classes');
  const evidence=input.license_evidence ? safeUri(input.license_evidence,'license_evidence') : null;
  if(license_status==='confirmed'&&!evidence) throw new TypeError('confirmed license status requires license_evidence');
  const validFrom=input.license_valid_from?dateTime(input.license_valid_from,'license_valid_from'):null;
  const validUntil=input.license_valid_until?dateTime(input.license_valid_until,'license_valid_until'):null;
  if(validFrom&&validUntil&&Date.parse(validUntil)<Date.parse(validFrom)) throw new RangeError('license_valid_until precedes license_valid_from');
  return {provider_id,provider_name,license_status,license_evidence:evidence,permitted_uses:[...new Set(uses)].sort(),asset_classes:[...new Set(assets)].sort(),license_valid_from:validFrom,license_valid_until:validUntil,license_notes:input.license_notes==null?null:String(input.license_notes)};
}

export function normalizeObservation(input, provider) {
  if(!provider) throw new TypeError('provider registration is required');
  const asset_class=assetClass(input.asset_class);
  if(!provider.asset_classes.includes(asset_class)) throw new Error(`provider is not registered for ${asset_class}`);
  const symbol=text(input.symbol,'symbol').toUpperCase();
  let base_currency, quote_currency;
  if(asset_class==='FX') {
    base_currency=currency(input.base_currency,'base_currency'); quote_currency=currency(input.quote_currency,'quote_currency');
    if(base_currency===quote_currency) throw new TypeError('FX base and quote currencies must differ');
  } else {
    base_currency=currency(input.base_currency || (asset_class==='BTC'?'BTC':asset_class==='ETH'?'ETH':input.currency),'base_currency');
    quote_currency=currency(input.quote_currency || input.currency,'quote_currency');
  }
  const value=dec(input.value,'value');
  if(Number(value)<=0) throw new RangeError('observation value must be positive');
  const effective_at=dateTime(input.effective_at,'effective_at'); const available_at=dateTime(input.available_at,'available_at');
  if(Date.parse(available_at)<Date.parse(effective_at) && input.allow_prepublication!==true) throw new RangeError('available_at cannot precede effective_at without explicit allow_prepublication');
  const source_ref=text(input.source_ref,'source_ref');
  const source_uri=input.source_uri?safeUri(input.source_uri,'source_uri'):null;
  const method=input.ingest_method||'manual';
  if(!['provider_api','csv','manual'].includes(method)) throw new TypeError('ingest_method must be provider_api, csv, or manual');
  const record={provider_id:provider.provider_id,asset_class,symbol,base_currency,quote_currency,value,unit:`${quote_currency}_per_${base_currency}`,effective_at,available_at,source_ref,source_uri,ingest_method:method,license_status:provider.license_status,license_evidence:provider.license_evidence,permitted_uses:provider.permitted_uses,qualification:'unqualified_pending_independent_review'};
  record.content_hash=hash(JSON.stringify(record));
  record.observation_id=record.content_hash;
  return record;
}

/** RFC4180-ish line parser supporting commas, escaped quotes, and CRLF. */
export function parseMarketCsv(csv) {
  if(typeof csv!=='string'||!csv.trim()) throw new TypeError('CSV content is required');
  const rows=[]; let row=[], cell='', quoted=false;
  for(let i=0;i<csv.length;i++){
    const c=csv[i];
    if(quoted){if(c==='"'&&csv[i+1]==='"'){cell+='"';i++;}else if(c==='"')quoted=false;else cell+=c;}
    else if(c==='"'){if(cell) throw new TypeError('unexpected quote in CSV');quoted=true;}
    else if(c===','){row.push(cell);cell='';}
    else if(c==='\n'){row.push(cell.replace(/\r$/,''));cell='';if(row.some(x=>x!==''))rows.push(row);row=[];}
    else cell+=c;
  }
  if(quoted) throw new TypeError('unterminated quoted CSV field');
  if(cell||row.length){row.push(cell.replace(/\r$/,''));if(row.some(x=>x!==''))rows.push(row);}
  if(rows.length<2) throw new TypeError('CSV requires a header and at least one data row');
  const headers=rows[0].map(x=>x.trim());
  if(new Set(headers).size!==headers.length||headers.some(x=>!x)) throw new TypeError('CSV headers must be non-empty and unique');
  return rows.slice(1).map((cells,index)=>{if(cells.length!==headers.length) throw new TypeError(`CSV row ${index+2} has wrong number of columns`);return Object.fromEntries(headers.map((h,i)=>[h,cells[i].trim()]));});
}
export function normalizeCsv(csv, provider) {
  return parseMarketCsv(csv).map((row,index)=>{try{return normalizeObservation({...row,ingest_method:'csv'},provider)}catch(error){throw new Error(`CSV row ${index+2}: ${error.message}`)}});
}
