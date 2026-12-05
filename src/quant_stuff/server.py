from __future__ import annotations

import argparse
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

from .core import Store


PAGE = """<!doctype html><html lang='en'><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>Quant Stuff · Local</title>
<style>body{font:16px system-ui;max-width:900px;margin:3rem auto;padding:0 1rem;color:#17202a}h1{margin-bottom:.2rem}.muted{color:#586575}.card{border:1px solid #ccd3da;border-radius:8px;padding:1rem;margin:1rem 0}code{background:#eef1f4;padding:.15rem .3rem}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style>
<h1>Quant Stuff</h1><p class='muted'>Local-only portfolio research scaffold · no broker or order execution</p>
<div class='card'><h2>Scope and data quality</h2><p>This increment stores instrument identities, point-in-time observations, portfolios, external flows, and explicit valuation records. It does not infer a total portfolio value. An observation with unknown availability is excluded from as-of queries.</p></div>
<div class='card'><h2>Local API</h2><p><code>GET /api/health</code>, <code>GET /api/instruments</code>, <code>POST /api/instruments</code>, <code>POST /api/observations</code>, <code>GET /api/portfolios</code>, <code>POST /api/portfolios</code>, <code>POST /api/flows</code>, <code>POST /api/valuations</code>, <code>GET /api/observations/as-of?instrument_id=…&decision_at=…</code></p><p>All POST routes accept JSON. See README for the implemented subset and known gaps.</p></div>
<div class='card'><h2>Stored instruments</h2><pre id='instruments'>Loading…</pre></div>
<script>fetch('/api/instruments').then(r=>r.json()).then(x=>document.querySelector('#instruments').textContent=JSON.stringify(x,null,2)).catch(()=>document.querySelector('#instruments').textContent='API unavailable');</script></html>"""


class Handler(BaseHTTPRequestHandler):
    store: Store

    def _send(self, status: int, value: object) -> None:
        body = json.dumps(value, ensure_ascii=False, default=str).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        route = urlparse(self.path)
        if route.path == "/":
            body = PAGE.encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        elif route.path == "/api/health":
            self._send(200, {"status": "ok", "mode": "local-only", "trading_enabled": False})
        elif route.path == "/api/instruments":
            self._send(200, self.store.list_instruments())
        elif route.path == "/api/portfolios":
            self._send(200, self.store.list_portfolios())
        elif route.path == "/api/observations/as-of":
            from urllib.parse import parse_qs
            query = parse_qs(route.query)
            try:
                self._send(200, self.store.observations_as_of(query["instrument_id"][0], query["decision_at"][0]))
            except (KeyError, ValueError) as exc:
                self._send(400, {"error": str(exc)})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self) -> None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length > 1_000_000:
                return self._send(413, {"error": "request too large"})
            body = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(body, dict):
                return self._send(400, {"error": "JSON object required"})
            path = urlparse(self.path).path
            if path == "/api/instruments":
                result = self.store.create_instrument(body)
            elif path == "/api/observations":
                result = self.store.add_observation(body)
            elif path == "/api/portfolios":
                result = self.store.create_portfolio(str(body.get("name", "")), str(body.get("reporting_currency", "")))
            elif path == "/api/flows":
                result = self.store.record_external_flow(str(body.get("portfolio_id", "")),
                    str(body.get("idempotency_key", "")), body.get("amount"), str(body.get("currency", "")),
                    str(body.get("occurred_at", "")), str(body.get("kind", "")))
            elif path == "/api/valuations":
                result = self.store.record_valuation(str(body.get("portfolio_id", "")), body.get("amount"),
                    str(body.get("currency", "")), str(body.get("as_of", "")),
                    str(body.get("coverage", "")), body.get("provenance", []))
            else:
                return self._send(404, {"error": "not found"})
            self._send(201, result)
        except (ValueError, KeyError, TypeError, json.JSONDecodeError) as exc:
            self._send(400, {"error": str(exc)})
        except Exception:
            self._send(500, {"error": "internal error"})

    def log_message(self, fmt: str, *args: object) -> None:
        # Keep local logs useful without dumping request bodies or financial values.
        super().log_message(fmt, *args)


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the local-only Quant Stuff prototype")
    parser.add_argument("--db", default="quant-stuff.sqlite3", help="SQLite database path")
    parser.add_argument("--host", default="127.0.0.1", help="Bind address (loopback by default)")
    parser.add_argument("--port", default=8000, type=int)
    args = parser.parse_args()
    Handler.store = Store(Path(args.db))
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"Quant Stuff listening on http://{args.host}:{args.port} (local-only; no trading)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
