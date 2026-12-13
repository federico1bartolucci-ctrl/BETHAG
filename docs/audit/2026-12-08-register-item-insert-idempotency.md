# Register item insert idempotency — 2026-12-08

## Finding and deterministic reproduction

The create path in `RegisterPage.saveItem()` inserted directly into `condominium_register_items` without a caller-owned ID or reconciliation. If PostgreSQL committed the row but the HTTP response was lost, the form could report failure while the item existed. Retrying generated another database ID and could create a duplicate technical-register item.

This is separate from:
- #788, which protects supplier creation;
- #769, which protects work and history creation;
- #770/#771/#772, which protect work expenses and Accounting ledger records;
- #681, which protects asynchronous Register loads across workspace/condominium switches.

## Correction

- Generate a stable UUID before the INSERT.
- Persist only the UUID and SHA-256 payload fingerprint in sessionStorage, scoped by authenticated user, workspace and condominium.
- Insert with the caller-owned UUID.
- On ambiguous responses, reconcile by exact ID, workspace and condominium and compare every submitted payload field.
- Reuse the same UUID after a lost response or stale reconciliation read.
- Reject changed payloads while the previous outcome remains uncertain.
- Fail closed if sessionStorage is unavailable or malformed.
- Keep the existing guarded update path unchanged.

## Runtime regression

Added `scripts/test-register-item-save-idempotency.mjs`, registered exactly once in `npm test`. The deterministic fixture covers:
1. Database commit followed by a lost HTTP response.
2. One temporarily stale reconciliation read.
3. Retry using the same persisted UUID.
4. Reconciliation of the original item without a second row.
5. Changed-payload rejection before another INSERT.
6. Preservation of the existing scoped update path.

## Safety and validation boundary

- Isolated branch from current `main`.
- No SQL or migration changes.
- No QA/Production access or writes; no live Supabase, Storage or R2 calls.
- No secrets or environment changes.
- Draft PR only; no merge, deploy, reset or manual workflow dispatch.
- Exact-head Build, full `npm test`, and PostgreSQL bootstrap are required before closure.
- Final authenticated QA APP-01..APP-15 remains a separate release gate.
