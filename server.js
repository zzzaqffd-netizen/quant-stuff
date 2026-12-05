import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle } from './api/index.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const server = createServer(async (req, res) => {
  if (req.url.startsWith('/api/')) return handle(req, res);
  if (req.url === '/' || req.url.startsWith('/index.html')) {
    const file = path.join(root, 'index.html');
    try { await access(file); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); createReadStream(file).pipe(res); }
    catch { res.writeHead(404); res.end('Not found'); }
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found');
});
const port = Number(process.env.PORT || 3000);
server.listen(port, '127.0.0.1', () => console.log(`Quant Stuff listening at http://127.0.0.1:${port}`));
