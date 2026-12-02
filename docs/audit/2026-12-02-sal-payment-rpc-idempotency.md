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
