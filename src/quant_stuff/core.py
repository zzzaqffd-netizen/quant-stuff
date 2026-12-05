from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any


SCHEMA = """
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS instruments (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  symbol TEXT NOT NULL,
  identity_json TEXT NOT NULL,
  currency TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(kind, identity_json)
);
CREATE TABLE IF NOT EXISTS observations (
  id TEXT PRIMARY KEY,
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  value TEXT NOT NULL,
  unit TEXT NOT NULL,
  effective_at TEXT NOT NULL,
  available_at TEXT,
  recorded_at TEXT NOT NULL,
  source TEXT NOT NULL,
  rights TEXT NOT NULL,
  source_version TEXT NOT NULL,
  quality TEXT NOT NULL DEFAULT 'unqualified'
);
CREATE INDEX IF NOT EXISTS observations_asof ON observations(instrument_id, available_at, effective_at);
CREATE TABLE IF NOT EXISTS portfolios (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  reporting_currency TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS external_flows (
  id TEXT PRIMARY KEY,
  portfolio_id TEXT NOT NULL REFERENCES portfolios(id),
  idempotency_key TEXT NOT NULL,
  amount TEXT NOT NULL,
  currency TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('contribution','withdrawal')),
  created_at TEXT NOT NULL,
  UNIQUE(portfolio_id, idempotency_key)
);
CREATE TABLE IF NOT EXISTS valuations (
  id TEXT PRIMARY KEY,
  portfolio_id TEXT NOT NULL REFERENCES portfolios(id),
  amount TEXT,
  currency TEXT NOT NULL,
  as_of TEXT NOT NULL,
  coverage TEXT NOT NULL CHECK(coverage IN ('complete','partial','unavailable')),
  provenance_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
"""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _dt(value: str) -> datetime:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("timestamps must include a timezone")
    return parsed.astimezone(timezone.utc)


def _decimal(value: Any, name: str) -> Decimal:
    if isinstance(value, float) or isinstance(value, bool):
        raise ValueError(f"{name} must be supplied as a decimal string or integer, not a float")
    try:
        result = Decimal(str(value))
    except (InvalidOperation, ValueError):
        raise ValueError(f"{name} must be a finite decimal") from None
    if not result.is_finite():
        raise ValueError(f"{name} must be finite")
    return result


def _canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


class Store:
    """SQLite persistence and guarded domain operations for a local prototype."""

    def __init__(self, path: str | Path = "quant-stuff.sqlite3"):
        self.path = str(path)
        with self.connect() as db:
            db.executescript(SCHEMA)

    def connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.path, timeout=15, isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA busy_timeout=15000")
        return db

    def create_instrument(self, payload: dict[str, Any]) -> dict[str, Any]:
        kind = str(payload.get("kind", "")).strip()
        symbol = str(payload.get("symbol", "")).strip().upper()
        currency = str(payload.get("currency", "")).strip().upper()
        if kind not in {"crypto_spot", "equity", "etf", "cash", "fx_pair"}:
            raise ValueError("unsupported instrument kind")
        if not symbol or not currency:
            raise ValueError("symbol and currency are required")
        # Identity is kind-specific: tickers alone are intentionally insufficient.
        fields = {
            "crypto_spot": ("network", "asset"),
            "equity": ("issuer", "share_class", "exchange", "listing_currency"),
            "etf": ("issuer", "share_class", "exchange", "listing_currency"),
            "cash": ("currency_code",),
            "fx_pair": ("base", "quote"),
        }[kind]
        identity = {key: str(payload.get(key, "")).strip() for key in fields}
        missing = [key for key, value in identity.items() if not value]
        if missing:
            raise ValueError(f"instrument identity requires: {', '.join(missing)}")
        identity_json = _canonical(identity)
        instrument_id = hashlib.sha256(f"{kind}:{identity_json}".encode()).hexdigest()
        with self.connect() as db:
            db.execute("INSERT OR IGNORE INTO instruments VALUES(?,?,?,?,?,?)",
                       (instrument_id, kind, symbol, identity_json, currency, _now()))
            row = db.execute("SELECT * FROM instruments WHERE id=?", (instrument_id,)).fetchone()
        return self._instrument(row)

    @staticmethod
    def _instrument(row: sqlite3.Row) -> dict[str, Any]:
        return {"id": row["id"], "kind": row["kind"], "symbol": row["symbol"],
                "identity": json.loads(row["identity_json"]), "currency": row["currency"]}

    def list_instruments(self) -> list[dict[str, Any]]:
        with self.connect() as db:
            return [self._instrument(row) for row in db.execute("SELECT * FROM instruments ORDER BY symbol")]

    def add_observation(self, payload: dict[str, Any]) -> dict[str, Any]:
        instrument_id = str(payload.get("instrument_id", ""))
        value = _decimal(payload.get("value"), "value")
        effective_at = _dt(str(payload.get("effective_at", ""))).isoformat()
        available_raw = payload.get("available_at")
        available_at = _dt(str(available_raw)).isoformat() if available_raw is not None else None
        if available_at and _dt(available_at) < _dt(effective_at):
            # This can be legitimate for scheduled/future facts, so do not forbid it.
            pass
        required = ("unit", "source", "rights", "source_version")
        if any(not str(payload.get(field, "")).strip() for field in required):
            raise ValueError("unit, source, rights, and source_version are required")
        observation_id = hashlib.sha256(_canonical(payload).encode()).hexdigest()
        with self.connect() as db:
            if not db.execute("SELECT 1 FROM instruments WHERE id=?", (instrument_id,)).fetchone():
                raise ValueError("unknown instrument_id")
            db.execute("INSERT OR IGNORE INTO observations VALUES(?,?,?,?,?,?,?,?,?,?,?)", (
                observation_id, instrument_id, str(value), str(payload["unit"]), effective_at,
                available_at, _now(), str(payload["source"]), str(payload["rights"]),
                str(payload["source_version"]), str(payload.get("quality", "unqualified"))))
        return {"id": observation_id, "effective_at": effective_at, "available_at": available_at,
                "value": str(value), "quality": str(payload.get("quality", "unqualified"))}

    def observations_as_of(self, instrument_id: str, decision_at: str) -> list[dict[str, Any]]:
        cutoff = _dt(decision_at).isoformat()
        with self.connect() as db:
            rows = db.execute("""SELECT * FROM observations
                WHERE instrument_id=? AND available_at IS NOT NULL AND available_at<=?
                ORDER BY effective_at, available_at, id""", (instrument_id, cutoff)).fetchall()
        return [dict(row) for row in rows]

    def create_portfolio(self, name: str, reporting_currency: str) -> dict[str, str]:
        if not name.strip() or not reporting_currency.strip():
            raise ValueError("name and reporting_currency are required")
        portfolio_id = hashlib.sha256(f"{name}:{reporting_currency}:{_now()}".encode()).hexdigest()
        with self.connect() as db:
            db.execute("INSERT INTO portfolios VALUES(?,?,?,?)",
                       (portfolio_id, name.strip(), reporting_currency.upper(), _now()))
        return {"id": portfolio_id, "name": name.strip(), "reporting_currency": reporting_currency.upper()}

    def list_portfolios(self) -> list[dict[str, Any]]:
        with self.connect() as db:
            rows = db.execute("SELECT * FROM portfolios ORDER BY created_at").fetchall()
        return [dict(row) for row in rows]

    def record_external_flow(self, portfolio_id: str, idempotency_key: str, amount: Any,
                             currency: str, occurred_at: str, kind: str) -> dict[str, Any]:
        value = _decimal(amount, "amount")
        if value <= 0:
            raise ValueError("flow amount must be positive; kind determines direction")
        if kind not in ("contribution", "withdrawal"):
            raise ValueError("kind must be contribution or withdrawal")
        if not idempotency_key.strip():
            raise ValueError("idempotency_key is required")
        time = _dt(occurred_at).isoformat()
        flow_id = hashlib.sha256(f"{portfolio_id}:{idempotency_key}".encode()).hexdigest()
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if not db.execute("SELECT 1 FROM portfolios WHERE id=?", (portfolio_id,)).fetchone():
                db.rollback()
                raise ValueError("unknown portfolio_id")
            old = db.execute("SELECT * FROM external_flows WHERE portfolio_id=? AND idempotency_key=?",
                             (portfolio_id, idempotency_key)).fetchone()
            if old:
                same = (old["amount"] == str(value) and old["currency"] == currency.upper()
                        and old["occurred_at"] == time and old["kind"] == kind)
                if not same:
                    db.rollback()
                    raise ValueError("idempotency key already used with different flow input")
                db.commit()
                return dict(old)
            db.execute("INSERT INTO external_flows VALUES(?,?,?,?,?,?,?,?)", (
                flow_id, portfolio_id, idempotency_key, str(value), currency.upper(), time, kind, _now()))
            row = db.execute("SELECT * FROM external_flows WHERE id=?", (flow_id,)).fetchone()
            db.commit()
        return dict(row)

    def record_valuation(self, portfolio_id: str, amount: Any | None, currency: str,
                         as_of: str, coverage: str, provenance: list[dict[str, Any]]) -> dict[str, Any]:
        if coverage not in {"complete", "partial", "unavailable"}:
            raise ValueError("invalid coverage")
        if coverage == "complete" and amount is None:
            raise ValueError("complete valuation requires amount")
        if coverage == "unavailable" and amount is not None:
            raise ValueError("unavailable valuation cannot assert an amount")
        value = None if amount is None else str(_decimal(amount, "amount"))
        valuation_id = hashlib.sha256(_canonical([portfolio_id, value, currency, as_of, coverage, provenance]).encode()).hexdigest()
        with self.connect() as db:
            if not db.execute("SELECT 1 FROM portfolios WHERE id=?", (portfolio_id,)).fetchone():
                raise ValueError("unknown portfolio_id")
            db.execute("INSERT OR IGNORE INTO valuations VALUES(?,?,?,?,?,?,?,?)", (
                valuation_id, portfolio_id, value, currency.upper(), _dt(as_of).isoformat(), coverage,
                _canonical(provenance), _now()))
        return {"id": valuation_id, "amount": value, "currency": currency.upper(),
                "coverage": coverage, "as_of": _dt(as_of).isoformat(), "provenance": provenance}

    def profit_control(self, portfolio_id: str, opening_valuation_id: str,
                       closing_valuation_id: str) -> dict[str, Any]:
        with self.connect() as db:
            opening = db.execute("SELECT * FROM valuations WHERE id=? AND portfolio_id=?",
                                 (opening_valuation_id, portfolio_id)).fetchone()
            closing = db.execute("SELECT * FROM valuations WHERE id=? AND portfolio_id=?",
                                 (closing_valuation_id, portfolio_id)).fetchone()
            if not opening or not closing:
                raise ValueError("unknown valuation")
            if opening["coverage"] != "complete" or closing["coverage"] != "complete":
                return {"status": "unavailable", "reason": "complete boundary valuations required", "value": None}
            if opening["currency"] != closing["currency"]:
                return {"status": "unavailable", "reason": "valuation currencies differ", "value": None}
            flows = db.execute("SELECT * FROM external_flows WHERE portfolio_id=? AND occurred_at>? AND occurred_at<=?",
                               (portfolio_id, opening["as_of"], closing["as_of"])).fetchall()
        if any(flow["currency"] != opening["currency"] for flow in flows):
            return {"status": "unavailable", "reason": "flow FX conversion is not implemented", "value": None}
        net_flows = sum((Decimal(flow["amount"]) * (1 if flow["kind"] == "contribution" else -1)
                         for flow in flows), Decimal(0))
        profit = Decimal(closing["amount"]) - Decimal(opening["amount"]) - net_flows
        return {"status": "exact_arithmetic_control", "value": str(profit), "currency": opening["currency"],
                "flow_count": len(flows), "note": "Control identity only; not realized/unrealized attribution."}
