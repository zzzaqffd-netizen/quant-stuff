import { addTradingSessions, compositeStress, isTradingSession, monteCarloSurvival, nextTradingSession, portfolioValueCurve, valuePortfolio, validateMarketCalendar } from '../lib/analytics.js';

const json = (res, status, value) => { res.statusCode = status; res.setHeader('content-type', 'application/json; charset=utf-8'); res.setHeader('cache-control', 'no-store'); res.end(JSON.stringify(value)); };
async function readBody(req) { let raw=''; for await (const chunk of req) { raw += chunk; if (raw.length > 500_000) throw Object.assign(new Error('request too large'), {status:413}); } let value; try { value=JSON.parse(raw||'{}'); } catch { throw new Error('valid JSON body required'); } if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('JSON object required'); return value; }
export async function handleAnalytics(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'POST' && url.pathname === '/api/analytics/calendar') {
      const body = await readBody(req); validateMarketCalendar(body.calendar);
      const result = body.operation === 'is_session' ? { date: body.date, is_session: isTradingSession(body.calendar, body.date) }
        : body.operation === 'next_session' ? { date: nextTradingSession(body.calendar, body.date, { inclusive: body.inclusive !== false }) }
          : body.operation === 'add_sessions' ? { date: addTradingSessions(body.calendar, body.date, body.count) }
            : (() => { throw new Error('operation must be is_session, next_session, or add_sessions'); })();
      return json(res, 200, { venue: body.calendar.venue, source: body.calendar.source, rights: body.calendar.rights, version: body.calendar.version, result });
    }
    if (req.method === 'POST' && url.pathname === '/api/analytics/valuation') { const body=await readBody(req); return json(res, 200, valuePortfolio(body)); }
    if (req.method === 'POST' && url.pathname === '/api/analytics/valuation-curve') { const body=await readBody(req); const { dates, ...input }=body; return json(res, 200, portfolioValueCurve(input, dates)); }
    if (req.method === 'POST' && url.pathname === '/api/analytics/monte-carlo-survival') return json(res, 200, monteCarloSurvival(await readBody(req)));
    if (req.method === 'POST' && url.pathname === '/api/analytics/composite-stress') return json(res, 200, compositeStress(await readBody(req)));
    return json(res, 404, { error: 'not found' });
  } catch (error) { return json(res, error.status || 400, { error: error.message || 'bad request' }); }
}
export default (req, res) => handleAnalytics(req, res);
