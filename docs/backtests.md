# Deterministic local strategy backtests

This increment adds a narrow, deterministic backtest API. It is simulation only, not a broker or an execution service.

## Routes

- `POST /api/backtests` computes and immutably stores one run artifact. Identical request/data retries return the same artifact; reusing `run_id` with changed inputs is refused.
- `GET /api/runs` lists saved artifacts.
- `GET /api/runs/{id}` reads a saved artifact.

## Request outline

```json
{
  "portfolio_id":"portfolio-id",
  "run_id":"optional-stable-run-name",
  "strategy":"dca",
  "start_at":"2025-01-01T00:00:00Z",
  "end_at":"2025-12-31T23:59:59Z",
  "initial_capital":"1000.00",
  "funding":[{"idempotency_key":"monthly-1","date":"2025-02-01T00:00:00Z","amount":"100.00"}],
  "target_weights":{"instrument-id":"1"},
  "market_policy":{"calendar_version":"user-sessions-v1","sessions":["2025-02-03T15:00:00Z"]},
  "cost_policy":{"fee_rate":"0.001"},
  "data_qualification":"unqualified"
}
```

Supported strategies: `buy_hold` (invest initial capital once, later contributions remain cash), `dca` (invest new funding on supplied eligible sessions), `target_weight_rebalance` (sell/buy toward target weights each eligible session), and `buy_only_target_weight` (only direct available cash toward underweights; never sells). All weight strings must sum exactly to `1`. All instruments must use the portfolio reporting currency; FX is not inferred in backtests. The user supplies the exact allowed market sessions and calendar version. A missing point-in-time observation skips that execution and emits a reason. The request's funding schedule is known as a plan, but no unlisted future data is made visible.

Artifacts include funding, simulated trades and fees, cash, positions, price references, valuation curve, execution reasons, approximate TWR and drawdown, an XIRR candidate status, data qualification, and input/data fingerprint. The finite-scan XIRR does not claim uniqueness. These results are not source-qualified merely because a run completed. Exchange minimums, tax lots, FX, settlement, dividends, a comprehensive market-calendar engine, survivorship controls, and independent approval are not implemented. Run `npm test` locally.
