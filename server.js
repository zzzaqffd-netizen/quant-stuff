import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle } from './api/index.js';
import { handleAccounting } from './lib/accounting-store.js';
import { handleExtensions } from './api/accounting-extensions.js';
import { handleAnalytics } from './api/analytics.js';
import { handleCorporateActions } from './api/corporate-actions.js';
import { handleMarketData } from './api/market-data.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (pathname.startsWith('/api/market-data')) return handleMarketData(req, res);
  if (pathname.startsWith('/api/corporate-actions')) return handleCorporateActions(req, res);
  if (pathname.startsWith('/api/analytics/')) return handleAnalytics(req, res);
  if (pathname.startsWith('/api/accounting/lots') || ['/api/accounting/dividends','/api/accounting/reinvestments','/api/accounting/corporate-actions'].includes(pathname)) return handleExtensions(req, res);
  if (pathname.startsWith('/api/accounting')) return handleAccounting(req, res);
  if (pathname.startsWith('/api/')) return handle(req, res);
  if (pathname === '/' || pathname.startsWith('/index.html') || pathname === '/accounting.html') {
    const filename = pathname === '/accounting.html' ? 'accounting.html' : 'index.html';
    const file = path.join(root, filename);
    try { await access(file); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); createReadStream(file).pipe(res); }
    catch { res.writeHead(404); res.end('Not found'); }
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found');
});
const port = Number(process.env.PORT || 3000);
server.listen(port, '127.0.0.1', () => console.log(`Quant Stuff listening at http://127.0.0.1:${port}`));
