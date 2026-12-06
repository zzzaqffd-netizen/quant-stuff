# Corporate actions API

`POST /api/corporate-actions` accepts an append-only, idempotent corporate action.

Supported `action` values:

- `dividend`: posts gross dividend income, withholding tax expense and net cash.
- `split` and `reverse_split`: exact ratio action. Lot quantities change after the effective timestamp; aggregate basis stays unchanged.
- `spinoff`: distributed instrument plus exact distribution ratio and optional basis allocation fraction. Basis allocation and distributed lot creation require broker/custodian evidence and independent review.
- `cash_in_lieu`: net cash, withholding expense and corporate-action income. Requires `related_action_id`.

All ratios use decimal strings. Fixed-point implementation uses 1e-8 units. This prototype does not infer issuer terms or tax treatment and does not make a split/spinoff legally qualified. Cash-in-lieu, fractional-share settlement and withholding require explicit evidence.

Events use account/idempotency uniqueness and conflict on a reused key with changed content.
