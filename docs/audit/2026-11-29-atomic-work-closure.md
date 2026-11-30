# Atomic condominium work closure

## Audit finding

The active Register closure path used a client-side compensation sequence: insert a `Chiusura` event, then conditionally update `condominium_works`. If the UPDATE committed but its HTTP response was lost, the client promise could reject. The helper then deleted the already-inserted event as a rollback. That could leave the work in `Completato` with no closure event.

This is distinct from the older #104 partial-success issue: current main used the event-first helper. The uncovered case was an ambiguous transport failure after the status update had committed.

## Correction

- Replace the two client-side writes and compensating delete with one PostgreSQL transaction exposed through an invoker RPC.
- Lock the scoped parent work row with `FOR UPDATE` so concurrent closure attempts serialize.
- Update the work status and insert its history event in the same transaction.
- Add a closure request UUID to event JSON plus a partial unique index scoped by workspace/work.
- Return the existing event for a retry with the same request ID.
- Keep the RPC `SECURITY INVOKER`, require an Auth user, and grant EXECUTE only to `authenticated`.
- Refresh the Register after an RPC error so an ambiguous response does not leave stale client state.

## Additional date invariant

The active Register model persists `condominium_works.start_date` (the form labels it “Inizio”). The original RPC accepted an `actual_end_date` earlier than that recorded start date, so a future-start work in `Da programmare` could be marked `Completato` before its recorded beginning.

The current branch:
- reads `start_date` under the same parent-row lock;
- checks the idempotent same-request retry first;
- rejects a new closure when `p_actual_end_date < start_date` with `WORK_CLOSURE_BEFORE_START_DATE`;
- applies the same precheck in the Register before confirmation;
- treats the database rejection as definitive, clears the pending request UUID and shows a specific validation message;
- keeps legacy rows with NULL `start_date` closable.

## Regression

The existing `scripts/test-work-closure-state-guard.mjs` remains included once through `npm test` and applies the proposed migration to an isolated PGlite PostgreSQL runtime.

It verifies:
- authenticated-only function execution and invoker security;
- scoped row locking and allowed state transitions;
- one event for a request ID, including retry after a simulated lost response;
- rejection of a different closure request after the work is completed;
- atomic rollback of the work update if event insertion fails;
- baseline reproduction: the previous RPC marked a future-start work `Completato` with an earlier `actual_end_date`;
- rejection of a closure date earlier than the recorded start date without changing status or history;
- compatibility for legacy rows with NULL `start_date`;
- active Register RPC wiring, local-date validation and definitive error handling.

The separate `scripts/test-postgres-work-closure-concurrency.mjs` workflow step uses two independent PostgreSQL 17 `psql` sessions. It verifies:
- distinct concurrent request IDs serialize; only one can close the work;
- concurrent retries with the same request ID return the same event ID without duplication;
- an early closure date is rejected and leaves the work and history unchanged.

The PostgreSQL concurrency test is run by the isolated `postgres-bootstrap` workflow job. It does not connect to QA or Production.

## Client retry identity

The Register retains the closure request UUID per workspace/condominium/work while the RPC outcome is uncertain. A retry in the same mounted page reuses that UUID; confirmed success and definitive scope/auth/state/date rejections clear it. Ambiguous transport or unconfirmed-response errors retain it so the server can return the already-committed event instead of treating the retry as a different closure request.

The request ID is held in component memory, not durable browser storage; a full page reload discards it. After reload, the user must inspect the refreshed work state rather than assume a retry will reuse the old ID.

## Migration boundary

The SQL is under `supabase/rebuild/proposed-forward-migrations/`, not `supabase/migrations/`. It does not alter the frozen canonical migration chain or any shared environment. Promotion requires review, exact SQL hash approval and a new migration freeze.

## Safety

No QA/Production database or Storage access or writes. No main changes, merge, deploy, reset or manual workflow dispatch.

## Current-main integration follow-up

During the current-main replay, the state-guard regression was found in the PR file set but was not actually registered in `npm test`. It is now registered exactly once. The PostgreSQL 17 concurrency rehearsal remains a separate isolated Build workflow step, and the local date regression remains registered exactly once. The replacement PR is based on current `main`; both proposed SQL and test paths are preserved without applying migrations to shared environments.
