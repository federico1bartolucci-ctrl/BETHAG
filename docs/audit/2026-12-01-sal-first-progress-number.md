# First SAL sequence number must start at one — 2026-12-01

## Finding and reproduction

The shared `validateWorkProgressSequence()` helper enforced consecutive numbering only when a preceding row existed. With an empty sequence, a new SAL numbered 5 was accepted because there was no `previous` row to compare.

The proposed database trigger had the same gap: it checked `NEW.progress_no = previous.progress_no + 1` only when a preceding row was found. A direct database insert could therefore create the first SAL as number 5, bypassing the application convention and the intended consecutive sequence invariant.

This is distinct from the existing skipped-number test, which starts with rows 1 and 3 and inserts number 5. That test exercises the branch where a previous row exists and did not cover an empty sequence.

## Correction

- The shared validator now expects number 1 when there is no preceding SAL; otherwise it expects the previous number plus one.
- The proposed database trigger now rejects a first inserted SAL unless `progress_no = 1`.
- Existing upsert behavior for an already-persisted progress number remains supported.
- The proposed SQL remains under `supabase/rebuild/proposed-forward-migrations/`, outside the frozen canonical migration chain.

## Regression coverage

- `scripts/test-sal-progress-sequence-validation.mjs`: runtime regression in the existing `npm test` chain for an empty sequence with requested number 5.
- `scripts/test-sal-progress-sequence-concurrency-contract.mjs`: executes the actual proposed migration in isolated PGlite, rejects first number 5, and accepts first number 1.
- `scripts/test-postgres-sal-progress-sequence-concurrency.mjs`: repeats the first-number check against the dedicated disposable PostgreSQL 17 CI database.

## Dependencies and safety

Stacked on PR #707 exact head `d0dae0b1de3fef9333c8508dc6645bbba51aeee4`. No protected historical SHA is changed or re-run.

No canonical migration, QA, Production, R2, secrets, or live Supabase data is modified. No merge, deploy, reset, or manual workflow dispatch.


## Parent/child inter-session race verification

The dedicated PostgreSQL 17 test now forces both lock orderings using independent `psql` sessions against the disposable local database only:

1. A child SAL insert acquires the parent-work row lock; a parent start-date update starts while that lock is held, is observed waiting in `pg_stat_activity`, then must reject after the SAL commits.
2. A parent start-date update acquires the row lock; a child SAL insert starts while it is held, is observed waiting, then must reject against the updated parent date after the update commits.

The test checks the committed parent/child state after each interleaving. The existing `npm test` PGlite contract additionally checks that both trigger functions remain `VOLATILE` (required for fresh READ COMMITTED snapshots in their post-lock SPI queries) and that both PostgreSQL inter-session cases remain wired into the dedicated PostgreSQL test.

No QA or Production database is used. The proposed SQL remains outside the canonical migration chain.
