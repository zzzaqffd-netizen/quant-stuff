import { sha256 } from './engine.js';

const SUPPORTED_ASSETS = new Set(['BTC', 'ETH']);
const LICENSE_STATES = new Set(['approved', 'restricted', 'unknown']);
const SOURCES = new Set(['api', 'csv', 'manual']);

function requiredText(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${field} is required`);
  return value.trim();
}

function timestamp(value, field, { nullable = false } = {}) {
  if (nullable && value == null) return null;
  if (typeof value !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new TypeError(`${field} must be an ISO timestamp with timezone`);
  }
  return new Date(Date.parse(value)).toISOString();
}

function normalizeInstrument(input) {
  const kind = requiredText(input?.kind, 'kind').toLowerCase();
  const symbol = requiredText(input?.symbol, 'symbol').toUpperCase();
  const currency = requiredText(input?.currency, 'currency').toUpperCase();
  let identity;
  if (kind === 'crypto_spot') {
    const network = requiredText(input.network, 'network').toLowerCase();
    const asset = requiredText(input.asset, 'asset').toUpperCase();
    if (!SUPPORTED_ASSETS.has(asset)) throw new TypeError('only BTC and ETH crypto observations are supported');
    identity = { network, asset };
  } else if (kind === 'etf') {
    identity = {
      issuer: requiredText(input.issuer, 'issuer'),
      share_class: requiredText(input.share_class, 'share_class'),
      exchange: requiredText(input.exchange, 'exchange').toUpperCase(),
      listing_currency: requiredText(input.listing_currency, 'listing_currency').toUpperCase(),
    };
  } else if (kind === 'fx_pair') {
    const base = requiredText(input.base, 'base').toUpperCase();
    const quote = requiredText(input.quote, 'quote').toUpperCase();
    if (base === quote) throw new TypeError('FX base and quote must differ');
    if (symbol !== `${base}${quote}`) throw new TypeError('FX symbol must be BASEQUOTE');
    identity = { base, quote };
  } else {
    throw new TypeError('kind must be crypto_spot, etf, or fx_pair');
  }
  const id = sha256({ kind, identity });
  return { id, kind, symbol, currency, identity };
}

/** Deterministic identity for supported price-observation instruments. */
export function registerMarketInstrument(store, input) {
  if (!store || !Array.isArray(store.instruments)) throw new TypeError('store.instruments must be an array');
  const instrument = normalizeInstrument(input);
  const previous = store.instruments.find(row => row.id === instrument.id);
  if (previous && JSON.stringify(previous) !== JSON.stringify(instrument)) throw new Error('instrument identity conflict');
  if (!previous) store.instruments.push(instrument);
  return previous || instrument;
}

/** Store a provenance/licensing assertion. Evidence is not inferred from provider names or URLs. */
export function registerProviderEvidence(store, input) {
  if (!store || !Array.isArray(store.provider_evidence)) throw new TypeError('store.provider_evidence must be an array');
  const provider = requiredText(input?.provider, 'provider');
  const evidence_reference = requiredText(input?.evidence_reference, 'evidence_reference');
  const license_status = requiredText(input?.license_status, 'license_status').toLowerCase();
  if (!LICENSE_STATES.has(license_status)) throw new TypeError('license_status must be approved, restricted, or unknown');
  if (!Array.isArray(input.instrument_ids) || input.instrument_ids.length === 0) throw new TypeError('instrument_ids must be a non-empty array');
  const instrument_ids = [...new Set(input.instrument_ids.map(id => requiredText(id, 'instrument_id')))].sort();
  for (const id of instrument_ids) if (!store.instruments.some(row => row.id === id)) throw new Error(`unknown instrument_id: ${id}`);
  const item = {
    provider,
    evidence_reference,
    license_status,
    usage_scope: requiredText(input.usage_scope, 'usage_scope'),
    instrument_ids,
    checked_at: timestamp(input.checked_at, 'checked_at'),
    expires_at: timestamp(input.expires_at, 'expires_at', { nullable: true }),
    notes: input.notes == null ? null : String(input.notes),
  };
  if (item.expires_at && Date.parse(item.expires_at) <= Date.parse(item.checked_at)) throw new TypeError('expires_at must be later than checked_at');
  item.id = sha256(item);
  const previous = store.provider_evidence.find(row => row.id === item.id);
  if (!previous) store.provider_evidence.push(item);
  return previous || item;
}

function evidenceFor(store, evidenceId, instrumentId, observedAt) {
  if (!evidenceId) return null;
  const evidence = store.provider_evidence.find(row => row.id === evidenceId);
  if (!evidence) throw new Error('unknown provider_evidence_id');
  if (!evidence.instrument_ids.includes(instrumentId)) throw new Error('provider evidence does not cover this instrument');
  if (evidence.license_status !== 'approved' || evidence.usage_scope !== 'market_data') return null;
  if (evidence.expires_at && Date.parse(evidence.expires_at) < Date.parse(observedAt)) return null;
  return evidence;
}

/** Ingest a single API, CSV-row, or manual observation with explicit point-in-time provenance. */
export function ingestObservation(store, input, { source_type = 'manual' } = {}) {
  if (!store || !Array.isArray(store.observations) || !Array.isArray(store.instruments)) throw new TypeError('store observations and instruments are required');
  if (!SOURCES.has(source_type)) throw new TypeError('source_type must be api, csv, or manual');
  const instrument_id = requiredText(input?.instrument_id, 'instrument_id');
  if (!store.instruments.some(row => row.id === instrument_id)) throw new Error('unknown instrument_id');
  const value = requiredText(input.value, 'value');
  if (!/^-?(0|[1-9]\d*)(\.\d{1,8})?$/.test(value) || !Number.isFinite(Number(value))) throw new TypeError('value must be a decimal with at most 8 places');
  const effective_at = timestamp(input.effective_at, 'effective_at');
  const available_at = timestamp(input.available_at, 'available_at');
  const source = requiredText(input.source || (source_type === 'manual' ? 'user-entered' : ''), 'source');
  const source_version = requiredText(input.source_version || 'manual-entry', 'source_version');
  const provider_evidence_id = input.provider_evidence_id == null ? null : requiredText(input.provider_evidence_id, 'provider_evidence_id');
  const evidence = evidenceFor(store, provider_evidence_id, instrument_id, available_at);
  const item = {
    instrument_id,
    value,
    unit: requiredText(input.unit, 'unit'),
    effective_at,
    available_at,
    source,
    source_type,
    source_version,
    provider_evidence_id,
    rights: evidence ? 'licensed-market-data' : (source_type === 'manual' ? 'user-entered' : 'unverified'),
    data_qualification: evidence ? 'qualified' : 'unqualified',
  };
  item.id = sha256(item);
  const previous = store.observations.find(row => row.id === item.id);
  if (!previous) store.observations.push(item);
  return previous || item;
}

function parseCsv(text) {
  if (typeof text !== 'string') throw new TypeError('CSV content must be text');
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field.length === 0) quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      if (row.some(cell => cell.trim())) rows.push(row);
      row = [];
    } else field += ch;
  }
  if (quoted) throw new TypeError('CSV contains an unterminated quoted field');
  row.push(field);
  if (row.some(cell => cell.trim())) rows.push(row);
  if (rows.length < 2) throw new TypeError('CSV must contain a header and at least one observation');
  const headers = rows[0].map(header => header.trim());
  if (new Set(headers).size !== headers.length) throw new TypeError('CSV headers must be unique');
  const required = ['instrument_id', 'value', 'unit', 'effective_at', 'available_at'];
  for (const name of required) if (!headers.includes(name)) throw new TypeError(`CSV missing required column: ${name}`);
  return rows.slice(1).map((cells, index) => {
    if (cells.length !== headers.length) throw new TypeError(`CSV row ${index + 2} has the wrong number of columns`);
    return Object.fromEntries(headers.map((header, i) => [header, cells[i].trim()]));
  });
}

/** Import CSV atomically: validation failures do not leave a partial batch in the supplied store. */
export function ingestObservationCsv(store, content, options = {}) {
  const rows = parseCsv(content);
  const staged = { ...store, observations: [...store.observations], instruments: store.instruments, provider_evidence: store.provider_evidence || [] };
  const imported = rows.map(row => ingestObservation(staged, row, { source_type: 'csv' }));
  store.observations.push(...imported.filter(item => !store.observations.some(existing => existing.id === item.id)));
  return imported;
}

/** Known-at lookup; observations with missing/future availability are never eligible. */
export function observationsAsOf(observations, instrumentId, decisionAt) {
  const cutoff = timestamp(decisionAt, 'decision_at');
  return observations.filter(row => row.instrument_id === instrumentId && row.available_at && row.effective_at &&
    Date.parse(row.available_at) <= Date.parse(cutoff) && Date.parse(row.effective_at) <= Date.parse(cutoff))
    .sort((a, b) => Date.parse(b.effective_at) - Date.parse(a.effective_at) || Date.parse(b.available_at) - Date.parse(a.available_at));
}
