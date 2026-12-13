# Condominium Storage deletion: keyset pagination under concurrent row deletion

Date: 2026-12-01

## Finding and reproduction

The deletion path collected document Storage pointers with ordered offset pagination (range(offset, offset + pageSize - 1)). Ordering by UUID made a static scan deterministic, but did not make page boundaries stable when another administrator deleted a document during the scan.

With page size 2 and rows 0001..0005:
- page one returns 0001, 0002;
- another session deletes 0001;
- the old second request uses offset 2 against the shortened set and returns 0004, 0005;
- document 0003 is never collected, although the condominium delete can subsequently remove its database row.

This is a destructive partial-cleanup risk: the corresponding private Storage object can be left behind.

## Correction

- Replace offset pagination with UUID keyset pagination (id > cursor, ascending id, bounded limit).
- Require every fetched row to contain a non-empty UUID cursor.
- Require strict cursor advancement and reject duplicate/out-of-order page IDs.
- Keep the existing structured/legacy path reconciliation, workspace-prefix validation, path deduplication, database-first deletion and exact Storage-removal confirmation.
- Keep the 1,000-row page cap.

## Runtime regression

Extended the existing scripts/test-condominium-storage-delete-outcome.mjs, already registered in npm test.

The test now:
- reproduces the old offset skip after deleting an earlier row;
- proves keyset pagination still collects the later document;
- checks stable 1,001-row paging and path deduplication;
- rejects malformed/non-advancing cursors;
- retains legacy data.storagePath, workspace ownership, partial Storage response and later-page failure cases;
- asserts production wiring uses gt("id", cursor), ascending UUID order and bounded limit(pageSize), with no offset range().

## Residual limitation

Keyset pagination prevents page-boundary drift caused by deletions of rows already passed by the cursor. It is not a repeatable-read snapshot across multiple PostgREST requests: a concurrent insert whose UUID sorts at or below the current cursor can still be missed. Before treating condominium deletion as fully race-proof, the deletion RPC/insert path needs a transactional fence that prevents or detects document creation during the collection-and-delete window. This PR does not claim that broader fence.

## Dependency and safety

- Reconstructed directly on current main in PR #761 as part of the transactional deletion/outbox implementation.
- The two forward-only migrations remain under `supabase/rebuild/proposed-forward-migrations/`, outside the canonical migration ledger.
- No QA/Production access or writes; no R2/Storage calls.
- No QA/Production access or writes, no Storage/R2 calls, no deployment, reset or manual workflow dispatch.
- Exact-head Build and PostgreSQL 17 CI required; Final QA APP-01..APP-15 remains a separate release gate.
