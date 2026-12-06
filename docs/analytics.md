# Market calendars, valuation, and scenario analytics

The analytics API accepts caller-supplied data; this repository bundles no exchange calendar, ETF listing, market prices, FX history, or provider license evidence. Do not call outputs decision-grade without verifying source identity, data coverage, availability timestamps, and usage rights.

## Explicit exchange calendar

`POST /api/analytics/calendar` accepts `calendar`, `operation` (`is_session`, `next_session`, or `add_sessions`), and `date`. Calendar input must include venue, IANA timezone, source, rights evidence, version, coverage dates, session weekdays, holidays, and optional special sessions. The implementation fails closed outside declared coverage. Holiday lists are venue-year-specific inputs: weekends alone are not a valid complete exchange calendar. A special session can explicitly open a normally closed day; a listed holiday closes a normal weekday. Early-close hours are not used to calculate execution prices.

## Valuation and curve

`POST /api/analytics/valuation` takes `portfolio_id`, `reporting_currency`, `decision_at`, positions (`instrument_id`, `quantity`), cash (`currency`, `amount`), price observations (`instrument_id`, `value`, `currency`, `effective_at`, `available_at`), and FX observations (`from_currency`, `to_currency`, `rate`, `effective_at`, `available_at`). FX rate means units of `to_currency` per one unit of `from_currency`; direct and inverse rates are supported. Any missing admissible price or FX rate yields `coverage: incomplete` and a null total rather than an invented mark. Point-in-time observations must have both timestamps no later than decision time.

`POST /api/analytics/valuation-curve` takes the same inputs plus unique `dates`. Every point is independently valued at 23:59:59.999 UTC on that date. Curves are nominal marked value series, not TWR or cash-flow-adjusted performance.

## Monte Carlo and composite stress

`POST /api/analytics/monte-carlo-survival` accepts initial value, annual arithmetic mean/volatility, horizon years, trial count, contributions, inflation-adjusted withdrawals, and a deterministic seed. It uses annual iid normal returns; survival and ending-value percentiles are unqualified scenario outputs, not forecasts or guarantees.

`POST /api/analytics/composite-stress` accepts current holdings with local-currency market values, per-instrument/asset-class return shocks, FX returns, rate change, bond durations, and inflation/horizon. It combines market and linear duration shocks, FX, and real-value deflation. Missing FX marks the scenario incomplete. The model omits convexity, correlations, liquidity, tax, volatility repricing, and nonlinear path effects.

No analytic endpoint persists runs. All numeric scenarios require independent review and should not be used as individualized investment advice.
