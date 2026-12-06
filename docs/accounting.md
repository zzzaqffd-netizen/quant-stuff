# Double-entry accounting module

The library-level accounting module at `lib/accounting.js` records immutable posted buy/sell, dividend, and tax events using exact 8-decimal fixed-point amounts. Every event includes journal lines with explicit debit/credit columns. Posting validates balance by currency and aborts before returning a changed state if any journal or projection invariant fails.

## Supported postings

- **Buy:** debit investment at total cost and credit cash; purchase fees are included in tax-lot basis.
- **Sell:** debit cash net of fees, debit brokerage fees, credit investment basis, and credit realized gain (or debit realized loss). Lots are consumed FIFO; a sale cannot exceed the available position.
- **Dividend:** debit cash net of withholding and withholding-tax expense, credit gross dividend income.
- **Tax:** accrue tax as expense/payable or settle a payable as debit payable/credit cash.

`postAccountingTransaction(state, transaction)` is a pure, immutable state transition with an idempotency guard. Integrators must persist the returned state and any related projection changes in a durable database transaction; this module does not claim to provide durable storage or cross-process locking. `projectAccounting` rebuilds account balances, positions, and remaining tax lots from the append-only event array. `reconcilePositions` and `reconcileTaxLots` compare these projections with broker/import snapshots and return explicit drift rows.

These are bookkeeping primitives, not tax advice. FIFO is the only supported lot-selection policy. Tax jurisdiction, wash-sale rules, settlement, FX, corporate actions, and broker-specific conventions are not implemented. Amounts and posting rules should be reviewed by a qualified accountant before use with actual financial records.

Run tests with `npm test` (Node.js 20+).
