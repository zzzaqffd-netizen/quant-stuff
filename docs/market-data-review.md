# Independent market-data sign-off

Ingestion does not qualify observations: each starts as `unqualified_pending_independent_review`. A review is an append-only, separate record and does not overwrite the source observation.

- `POST /api/market-data/reviews` body: `{ "observation_id":"<observation hash>", "reviewer_id":"reviewer-1", "submitter_id":"ingestor-1", "decision":"approved|rejected", "evidence_ref":"review-ticket-or-document", "notes":"optional" }`.
- `GET /api/market-data/reviews?observation_id=<hash>` returns review history and reports `independently_reviewed` only if an approved decision exists; otherwise it stays pending. A rejected review alone never qualifies the data.
- The same reviewer cannot submit a second, conflicting decision for one observation. Reviewer and submitter must have different IDs. Every review requires an evidence reference.

Important security boundary: these APIs validate the declared identities but do not authenticate them. A deployment must put the routes behind authenticated access control, derive reviewer/submitter IDs from trusted identity claims (not user-provided JSON), and authorize independent reviewers. Until that is deployed and verified, review records are attestations only; do not treat them as proven independent sign-off or use data as verified. `submitted_by` defaults to `unknown` for legacy observations, so their submitter must be resolved from ingestion audit records before review.
