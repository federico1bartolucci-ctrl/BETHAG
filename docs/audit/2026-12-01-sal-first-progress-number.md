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

## Persisted SAL number immutability — 2026-12-02

A direct database update could change an existing row's `progress_no` while the trigger checked only the new row's date and cumulative-percentage neighbours. Reproduction: with rows 1/2/3, update row 3 from number 3 to 4. The old trigger accepted the write, leaving the persisted sequence 1/2/4.

Correction: the proposed child trigger now rejects any UPDATE that changes `progress_no` for an existing SAL. The application edits an existing SAL through the same `(work_id, progress_no)` upsert key, so ordinary edits retain the number; adding a new SAL still uses the consecutive INSERT rule. Renumbering requires an explicit reviewed data migration rather than a single-row update.

Regression coverage:
- The PGlite contract executes the actual proposed migration, attempts the 3→4 direct update, requires SQLSTATE 23514 with the immutability message, and verifies the stored sequence remains 1/2/3. It runs in the existing `npm test` chain.
- The dedicated PostgreSQL 17 test repeats the direct UPDATE against the isolated disposable database and verifies the same unchanged sequence.

The first test fixture initially targeted row 2; that was rejected by the pre-existing chronological-date guard and did not prove the numbering defect. The fixture was corrected to target row 3, for which date and percentage checks pass, exposing the missing numbering guard. The test-only exact-head CI then failed with `Missing expected rejection`, confirming the defect before the SQL correction.

The proposed migration remains outside `supabase/migrations`. No QA/Production database, live Supabase project, canonical migration, merge, deploy or reset was used.


## Current integration record — 2026-12-13

This change has been reconstructed directly on current `main` after PR #765 was merged as `b738ff4e2831855939bbcc01a7ddfa2d29b4f0c5`. The branch contains only the seven SAL sequence-specific files shown in the PR comparison. The proposed migration remains unexecuted and outside the canonical migration chain. Exact-head CI is pending for reconstructed commit `3363ab0d07f9ca2d67541bc04de2878102e95707`.
