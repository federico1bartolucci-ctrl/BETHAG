# Accounting auxiliary-record idempotency

Date: 13 December 2026

## Audit finding

The create branches of `AccountingPage.saveFund()`, `saveTax()` and `saveCase()` inserted into `condominium_funds`, `condominium_tax_obligations` and `condominium_legal_cases` without a caller-owned primary key or a reconciliation read. If PostgreSQL committed an INSERT but the HTTP response was lost, retrying could create a second fund, tax obligation or legal case.

## Correction

- Persist a stable UUID and SHA-256 payload fingerprint in `sessionStorage` before each create.
- Scope pending tokens by authenticated user, workspace, condominium and table.
- Insert using the stable UUID as the row primary key.
- On ambiguous outcomes, reconcile by exact ID, workspace and condominium.
- Accept only a row whose supplied payload fields match exactly.
- Preserve unresolved tokens on transport or reconciliation failures and reject changed payloads.
- Serialize simultaneous same-tab submissions for the same record context so they share one in-flight insert and UUID.
- Leave existing update paths unchanged.

## Regression coverage

- `scripts/test-accounting-auxiliary-record-idempotency.mjs`: simulates a database commit followed by a lost HTTP response and a temporarily stale reconciliation read for all three tables, then verifies same-token retry reconciles the original row without creating a duplicate.
- The same regression also verifies concurrent same-tab submissions issue only one database insert and allocate one UUID.
- `scripts/test-accounting-edit-zero-row-guards.mjs` verifies that the three create handlers use the idempotent helper while edit paths retain workspace/condominium scoping and zero-row guards.

Both tests are registered in `npm test`.

## Integration

This change has been reconstructed directly on current `main` after PR #772 (ledger insert idempotency) and PR #770 (work-expense idempotency) were integrated. It contains only the additional helper and the three Accounting create-path integrations; existing ledger and Register protections remain in `main`.

No SQL or migrations. No QA/Production access or writes, no live Supabase/Storage/R2 calls, no secrets changes, deployment, reset or manual workflow dispatch. `sessionStorage` does not provide cross-device or cross-tab durability; a durable server-side idempotency key would be a separate enhancement.

Exact-head Build and Baseline Safety are required before merge. Authenticated Final QA APP-01..APP-15 remains a separate release gate.
