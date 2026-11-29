# Atomic condominium work closure

## Audit finding

The active Register closure path used a client-side compensation sequence: insert a `Chiusura` event, then conditionally update `condominium_works`. If the UPDATE committed but its HTTP response was lost, the client promise could reject. The helper then deleted the already-inserted event as a rollback. That could leave the work in `Completato` with no closure event.

This is distinct from the older #104 partial-success issue: the current main already uses the `workClosure.mjs` helper and writes the event before the status transition. The uncovered case is an ambiguous transport failure after the status update has committed.

## Correction

- Replace the two client-side writes and compensating delete with one PostgreSQL transaction exposed through an invoker RPC.
- Lock the scoped parent work row with `FOR UPDATE` so concurrent closure attempts serialize.
- Update the work status and insert its history event in the same transaction.
- Add a closure request UUID to event JSON and a partial unique index scoped by workspace/work.
- Return the existing event for a retry using the same request ID.
- Keep the RPC `SECURITY INVOKER`, require an Auth user, and grant EXECUTE only to `authenticated`.
- Refresh the Register after an RPC error so an ambiguous response does not leave stale client state.

## Regression

The existing `scripts/test-work-closure-state-guard.mjs` remains included once through `npm test` and now applies the proposed migration to an isolated PGlite PostgreSQL runtime.

It verifies:
- authenticated-only function execution and invoker security;
- scoped row locking and allowed state transitions;
- one event for a request ID, including retry after a simulated lost response;
- rejection of a different closure request after the work is completed;
- atomic rollback of the work update if event insertion fails;
- active Register wiring and test-chain inclusion.



The PGlite regression exercises atomicity, idempotent retry and post-completion rejection sequentially. It does not open two concurrent database sessions. The SQL row-lock clause is present, but a dedicated two-session PostgreSQL 17 race rehearsal for this new RPC remains pending before migration promotion.

## Client retry identity

The Register retains the closure request UUID per workspace/condominium/work while the RPC outcome is uncertain. A retry in the same mounted page reuses that UUID; confirmed success and definitive scope/auth/state rejections clear it. Ambiguous transport or unconfirmed-response errors retain it so the server can return the already-committed event instead of treating the retry as a different closure request. The request ID is held in component memory, not durable browser storage; a full page reload discards it, so after reload the user must inspect the refreshed work state rather than assume a retry will reuse the old ID.

## Migration boundary

The SQL is under `supabase/rebuild/proposed-forward-migrations/`, not `supabase/migrations/`. It does not alter the frozen canonical migration chain or any shared environment. Promotion requires review, exact SQL hash approval and a new migration freeze.

## Safety

No QA/Production database or Storage access or writes. No main changes, merge, deploy, reset or manual workflow dispatch.
