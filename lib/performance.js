const DECIMAL = /^(-?)(0|[1-9]\d*)(?:\.(\d{1,8}))?$/;

function numericAmount(value, field) {
  if (typeof value !== 'string' && !(typeof value === 'number' && Number.isSafeInteger(value))) {
    throw new TypeError(`${field} must be a decimal string or safe integer`);
  }
  const text = String(value);
  if (!DECIMAL.test(text)) throw new TypeError(`${field} must have at most 8 decimal places`);
  const number = Number(text);
  if (!Number.isFinite(number)) throw new TypeError(`${field} must be finite`);
  return number;
}

function qualification() {
  return {
    data_qualification: 'unqualified',
    qualification_reasons: ['Provider and licensing evidence was not supplied to this calculation.'],
  };
}

/**
 * Link subperiod returns using valuations immediately before/after each external flow.
 * flow_at_start is signed: contributions are positive and withdrawals negative.
 * Numeric output is explicitly approximate; source and licensing qualification is separate.
 */
export function twr(periods) {
  if (!Array.isArray(periods) || periods.length === 0) {
    return { status: 'unavailable', value: null, reason: 'no boundary valuations', ...qualification() };
  }

  let index = 1;
  const subperiods = [];
  for (let i = 0; i < periods.length; i += 1) {
    const period = periods[i];
    if (!period || period.start == null || period.end == null || period.flow_at_start == null) {
      return { status: 'unavailable', value: null, reason: `missing boundary valuation or flow timing in subperiod ${i + 1}`, ...qualification() };
    }
    const start = numericAmount(period.start, `subperiod ${i + 1} start`);
    const end = numericAmount(period.end, `subperiod ${i + 1} end`);
    const flow = numericAmount(period.flow_at_start, `subperiod ${i + 1} flow_at_start`);
    const denominator = start + flow;
    if (!(denominator > 0) || end < 0 || !Number.isFinite(denominator)) {
      return { status: 'unavailable', value: null, reason: `non-positive or invalid subperiod base in subperiod ${i + 1}`, ...qualification() };
    }
    const subperiodReturn = end / denominator - 1;
    index *= 1 + subperiodReturn;
    if (!Number.isFinite(index)) {
      return { status: 'unavailable', value: null, reason: 'linked return exceeds numeric range', ...qualification() };
    }
    subperiods.push({ return: subperiodReturn });
  }
  return {
    status: 'approximate_numeric',
    value: index - 1,
    methodology: 'linked subperiod returns; external flows are applied at subperiod start',
    subperiods,
    ...qualification(),
  };
}

function flowRows(flows) {
  if (!Array.isArray(flows)) throw new TypeError('flows must be an array');
  return flows.map((flow, index) => {
    if (!flow || typeof flow.date !== 'string' || !Number.isFinite(Date.parse(flow.date))) {
      throw new TypeError(`flow ${index + 1} date must be valid`);
    }
    return { time: Date.parse(flow.date), amount: numericAmount(flow.amount, `flow ${index + 1} amount`) };
  }).sort((a, b) => a.time - b.time);
}

/**
 * Find XIRR roots by scanning a declared finite log-rate domain and bisecting sign changes.
 * This intentionally reports candidate roots, never a proof of uniqueness. Amounts and dates
 * are validated, but the result remains approximate and unqualified absent provider/licensing evidence.
 */
export function xirr(flows, policy = {}) {
  const rows = flowRows(flows);
  if (rows.length < 2 || !rows.some(row => row.amount < 0) || !rows.some(row => row.amount > 0)) {
    return { status: 'unavailable', value: null, reason: 'cash flows need at least one positive and one negative amount', ...qualification() };
  }

  const tolerance = policy.rate_tolerance ?? 1e-8;
  const low = policy.log_rate_min ?? Math.log(1e-6);
  const high = policy.log_rate_max ?? Math.log(1e6);
  const steps = policy.scan_steps ?? 20000;
  if (!Number.isFinite(tolerance) || tolerance <= 0 || !Number.isFinite(low) || !Number.isFinite(high) || low >= high ||
      !Number.isInteger(steps) || steps < 1 || steps > 200000) {
    throw new TypeError('invalid XIRR search policy');
  }

  const origin = rows[0].time;
  const scale = Math.max(...rows.map(row => Math.abs(row.amount)));
  const dated = rows.map(row => ({ t: (row.time - origin) / 86400000 / 365, c: row.amount / scale }));
  const npv = logRate => dated.reduce((sum, flow) => sum + flow.c * Math.exp(-flow.t * logRate), 0);
  const roots = [];
  const addRoot = logRate => {
    const rate = Math.exp(logRate) - 1;
    if (Number.isFinite(rate) && rate > -1 && !roots.some(root => Math.abs(root - rate) < tolerance * 4)) roots.push(rate);
  };
  const bisect = (left, right, fLeft) => {
    for (let iteration = 0; iteration < 120 && right - left > tolerance; iteration += 1) {
      const middle = (left + right) / 2;
      const fMiddle = npv(middle);
      if (!Number.isFinite(fMiddle)) return null;
      if (fMiddle === 0) return middle;
      if ((fLeft < 0 && fMiddle > 0) || (fLeft > 0 && fMiddle < 0)) right = middle;
      else { left = middle; fLeft = fMiddle; }
    }
    return (left + right) / 2;
  };

  let previousX = low;
  let previousY = npv(previousX);
  if (previousY === 0) addRoot(previousX);
  for (let i = 1; i <= steps; i += 1) {
    const x = low + (high - low) * i / steps;
    const y = npv(x);
    if (y === 0) addRoot(x);
    else if (Number.isFinite(previousY) && Number.isFinite(y) &&
      ((previousY < 0 && y > 0) || (previousY > 0 && y < 0))) {
      const root = bisect(previousX, x, previousY);
      if (root !== null) addRoot(root);
    }
    previousX = x;
    previousY = y;
  }

  const searchDomain = [Math.exp(low) - 1, Math.exp(high) - 1];
  if (roots.length === 0) {
    return { status: 'unavailable', value: null, reason: 'no root found in configured search domain', search_domain: searchDomain, ...qualification() };
  }
  if (roots.length > 1) {
    return { status: 'ambiguous', value: null, candidates: roots.sort((a, b) => a - b), search_domain: searchDomain, ...qualification() };
  }
  return {
    status: 'candidate_not_proven_unique',
    value: roots[0],
    search_domain: searchDomain,
    reason: 'finite scan cannot prove global uniqueness',
    ...qualification(),
  };
}
