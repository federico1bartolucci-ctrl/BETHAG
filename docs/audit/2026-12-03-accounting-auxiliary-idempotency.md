# Accounting auxiliary-record idempotency

## Audit finding
The create branches of AccountingPage.saveFund(), saveTax() and saveCase() inserted into condominium_funds, condominium_tax_obligations and condominium_legal_cases without a caller-owned primary key or a reconciliation read. If PostgreSQL committed an INSERT but the HTTP response was lost, retrying could create a second fund, tax obligation or legal case.

This is separate from PR #772, which protects manual ledger entries, and #770/#771, which protect Register work expenses.

## Correction
- Persist a stable UUID and SHA-256 payload fingerprint in sessionStorage before each create.
- Scope pending tokens by authenticated user, workspace, condominium and table.
- Insert using the stable UUID as the row primary key.
- On ambiguous outcomes, reconcile by exact ID, workspace and condominium.
- Accept only a row whose supplied payload fields match exactly.
- Preserve unresolved tokens on transport or reconciliation failures and reject changed payloads.
- Leave existing update paths unchanged.

## Runtime regression
Added scripts/test-accounting-auxiliary-record-idempotency.mjs. It simulates a database commit followed by a lost HTTP response for each of the three tables, retries with the same token, verifies one persisted row, and asserts source wiring and changed-payload rejection. The test is registered once in npm test.

## Scope
Stacked on the isolated PR #772 branch at 631bac8fb7dfb1c7c9970fdba1c071a68fabe465. No SQL or migrations. No QA/Production access, writes, merge, deploy, reset or manual workflow dispatch. Exact-head CI is required before certification. sessionStorage does not provide cross-device or cross-tab durability; a durable server-side idempotency key would be a separate enhancement.
