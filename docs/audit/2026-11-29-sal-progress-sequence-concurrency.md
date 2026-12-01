# Concurrent SAL sequence integrity — 2026-11-29

## Finding

The active saveCondominiumWorkProgress flow validates neighbouring SAL rows in the client, then performs a separate Supabase upsert. The validation is correct for one writer, but it is not atomic with the write.

A concrete stale-snapshot reproduction starts with cumulative SAL percentages 30%, 50%, 70%:

- Administrator A edits SAL 1 from 30% to 50%. Against the original snapshot, 50% is not greater than SAL 2's 50%, so the client validator accepts it.
- Administrator B edits SAL 2 from 50% to 30%. Against the same original snapshot, 30% is not lower than SAL 1's 30%, so the client validator accepts it.
- If both upserts commit concurrently, the stored sequence can become 50%, 30%, 70%, violating the cumulative invariant.

The Production schema snapshot records the unique (work_id, progress_no) constraint and the AFTER trigger that synchronizes the parent financial summary. That summary trigger locks the parent work row, but it runs after the SAL row has been written and does not validate chronological or cumulative neighbour invariants. The existing BEFORE scope/accounting triggers also do not enforce the sequence.

## Proposed correction

Add a proposed forward migration outside the frozen canonical migration directory. Its BEFORE INSERT/UPDATE trigger:

- locks the parent condominium_works row with FOR UPDATE;
- reads previous and next SAL rows only after acquiring that lock;
- validates work date bounds, chronological order and cumulative percentages;
- revalidates workspace and condominium scope even when either scope column is changed independently;
- enforces consecutive numbering for genuinely new rows;
- rejects moving an existing SAL between works;
- revokes direct EXECUTE from application roles; the function is invoked only by the table trigger.

The parent-row lock serializes all writes for the same work. A second transaction must validate against the first transaction's committed result instead of reusing a stale client snapshot.

## Regression

- scripts/test-sal-progress-sequence-concurrency-contract.mjs is registered exactly once in npm test and reproduces the stale-snapshot inversion using the existing runtime validator.
- scripts/test-postgres-sal-progress-sequence-concurrency.mjs applies the proposed trigger to a dedicated disposable PostgreSQL 17 database and runs two real concurrent transactions. It asserts that the first update commits and the second stale update is rejected, preserving [50, 50, 70].
- The PostgreSQL test also checks consecutive numbering, cumulative percentage and work-date bounds.

## Migration and release boundary

This SQL remains under supabase/rebuild/proposed-forward-migrations/, not supabase/migrations/. It does not alter the frozen 28-file clean-install chain, the 19-increment cutover approval, or any historical SQL hash.

Promotion to the deployable canonical chain requires a new reviewed migration freeze, exact SQL hash approval and the normal release/cutover gates. This PR does not authorize deployment.

## Safety

- No QA or Production connection or write.
- No main modification.
- No merge, deploy, reset or manual workflow dispatch.


## Residual parent-update gap found — 2026-12-01

The first concurrency trigger validated dates and scope only when a SAL row was inserted or updated. The active work-edit form can independently change `condominium_works.start_date`, `expected_end_date`, `workspace_id` and `condominium_id`. Such a parent edit could therefore make already-persisted SAL rows fall outside the work date interval or leave their workspace/condominium scope inconsistent, without firing the child trigger.

The same proposed migration now adds a SECURITY DEFINER parent BEFORE UPDATE trigger on those four fields. It:
- rejects an inverted work date interval;
- rejects a new start date later than any existing SAL date;
- rejects an expected end date earlier than any existing SAL date;
- rejects changing workspace or condominium while SAL rows remain linked;
- uses the same parent row as the serialization point as the child trigger, preserving ordering between parent edits and concurrent SAL writes;
- keeps the function outside the frozen canonical migration chain and revokes direct EXECUTE from application roles.

The existing `npm test` concurrency-contract script now executes the actual proposed migration in isolated PGlite and tests rejected and accepted parent edits. The separate PostgreSQL 17 CI test also covers the same parent-update cases. No canonical migration, QA database or Production data is changed.
