# SAL payment RPC idempotency

Date: 2 December 2026

## Finding

The atomic payment RPCs in PR #344 committed the ledger movement, SAL update and work-history event in one PostgreSQL transaction. However, the RPCs had no client request key. If PostgreSQL committed and the HTTP response was lost, retrying the same partial payment could create a second ledger movement and event whenever the SAL still had sufficient residual value. Atomicity prevented partial writes but did not make the operation idempotent.

## Correction

- Require a client-generated UUID request key for both partial and full SAL payment RPCs.
- Persist the key in the ledger entry JSON and enforce uniqueness per workspace with a partial unique index.
- Lock the work and SAL, look up an existing request before normal paid-state guards, and return the original ledger entry ID for an exact retry.
- Reject reuse of a key with a different work, SAL, condominium, date or amount.
- Include the request key in the work-history event; the event remains in the same transaction as the ledger and SAL updates.
- Persist the client request key in localStorage until a definitive SQL rejection or confirmed response. A transport/response ambiguity retains the key; changing the payment payload while the outcome is unresolved is blocked.

## Runtime regressions

Extended the existing `scripts/test-work-progress-payment-atomicity.mjs`, already registered in `npm test`.

Coverage includes:
- duplicate partial-payment RPC call after commit returns the original ledger ID;
- duplicate full-payment RPC call returns the original ledger ID;
- no second ledger movement or event is created on retry;
- reuse of a request key with a different amount or SAL is rejected;
- missing request IDs are rejected;
- client retains the same key after a simulated lost response;
- client blocks a changed payload while an earlier outcome is unresolved;
- client clears the key after confirmed success or a definitive SQLSTATE rejection;
- existing cumulative-payment, overpayment and transaction-rollback tests remain intact.

## Safety

- Changes remain on the existing isolated Draft PR #344 branch.
- Proposed-forward migration only; canonical migration history is untouched.
- No QA/Production access or writes.
- No live Supabase, Storage or R2 calls.
- No secrets, merge, deploy, reset or manual workflow dispatch.


## Browser-profile scope

The persistent key is scoped by authenticated user, workspace and SAL, so another account in the same browser does not inherit the first user's pending request. It is shared across tabs in the same browser profile. It is not shared across different devices or browser profiles; those are separate user-initiated requests and require a server-issued durable operation token if cross-device deduplication is required.

## SAL creation percentage integrity — 2 December 2026

### Finding

The atomic `create_condominium_work_progress_atomic` RPC still silently clamped `p_percentage` to 0–100 and clamped the cumulative work percentage to 100. The Register handler also clamped/coerced the raw input before the RPC. This meant negative, blank, malformed or over-100 values could be persisted as a different valid percentage, and cumulative percentages above 100 could be hidden.

### Correction

- Preserve the raw percentage input until validation; blank input is no longer converted to zero.
- Reject non-numeric, non-finite, null, negative and over-100 percentages in the client helper.
- Repeat the range check inside PostgreSQL so direct RPC callers cannot bypass it.
- Reject existing malformed SAL percentages and cumulative work percentages above 100; do not clamp.
- Keep 0 and 100 as valid boundaries and preserve numeric-string compatibility.

### Regression

- Runtime helper cases cover 0/100, numeric strings, negative/over-100, NaN/infinities, blank/whitespace, null/undefined and booleans.
- PGlite applies the proposed migration on PostgreSQL-compatible runtime and verifies 0/100 acceptance, invalid percentage rejection, cumulative-over-100 rejection and no extra SAL rows.
- The existing `test-sal-creation-guards.mjs` and `test-work-progress-payment-atomicity.mjs` remain in the `npm test` chain; no duplicate test registration.

### Scope

- Implemented on the existing isolated Draft PR #344 branch; no new PR created.
- Proposed-forward migration only; canonical migration history unchanged.
- CI must pass on the final updated head before closure.


## Idempotency payload completeness — 2 December 2026

### Additional defect reproduced

The request fingerprint and both PostgreSQL retry lookups previously bound the idempotency key to workspace, actor, condominium, work, SAL, date and amount, but omitted the user-supplied payment notes. A retry with the same UUID and changed notes therefore returned the original ledger entry as success without reporting that the requested notes differed.

### Correction

- Include the exact `p_notes` text in the browser request fingerprint for partial and full payments.
- Pass the same notes value to the client idempotency helper and RPC call.
- Select the persisted ledger `notes` column in both RPCs and reject a reused request ID when the expected notes differ.
- Preserve same-key/same-payload retries and the existing transactional ledger/SAL/event behavior.

### Runtime regression

The existing PGlite payment test now checks changed-note reuse for both partial and full payment RPCs. The client runtime test verifies that changed notes are rejected before another RPC call. The test remains registered exactly once in `npm test`.

The new behavior requires exact-head npm test and PostgreSQL bootstrap certification before closure.
