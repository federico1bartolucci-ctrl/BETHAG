# Work-document link replacement concurrency — 2026-11-29

## Finding

The active Register save path used reconcileWorkDocumentLinks() with a read/diff/write sequence. The helper correctly added new links before deleting obsolete links and preserved existing links on a single-session insert failure. It did not serialize two administrators saving from the same snapshot.

Reproduction from an existing set [101, 102]:

- Session A opens the modal and selects [101].
- Session B opens the modal and selects [102].
- Both read the same persisted snapshot [101, 102].
- A computes deletion of 102; B computes deletion of 101.
- Both deletes succeed; the final set becomes empty, although each administrator selected one document.

The existing work-document PRs cover insert/delete failures and malformed reads, not this stale-snapshot race.

## Correction

- Add public.replace_condominium_work_documents() as a SECURITY INVOKER RPC.
- Lock the parent work row with FOR UPDATE before reading the authoritative link set.
- Pass the modal's original link snapshot and desired link set to the RPC.
- Return idempotent success if the desired set is already persisted, including after a lost response.
- Reject a stale, different selection with WORK_DOCUMENT_LINKS_CONCURRENT_CHANGE instead of silently overwriting another administrator's change.
- Delete only obsolete rows and insert only missing rows in one transaction, preserving title/notes/created_at for unchanged links; any insert/delete/trigger failure rolls back the prior set.
- Keep the migration under proposed-forward-migrations; do not alter the frozen canonical chain.

## Regression

- scripts/test-work-document-link-replacement-atomicity.mjs is registered exactly once in npm test and exercises the RPC against isolated PGlite with RLS and authenticated-only EXECUTE.
- The test reproduces the old stale-snapshot deletion race, verifies compare-and-swap conflict handling, same-desired retry, empty-set replacement, invalid inputs, unchanged-link metadata preservation and transactional rollback.
- scripts/test-postgres-work-document-link-concurrency.mjs runs two independent PostgreSQL 17 sessions. It observes the second PostgreSQL backend waiting on the parent-row lock, proves a stale conflicting save is rejected, a refreshed retry succeeds, and concurrent identical saves are idempotent.

## Dependency and safety

- Draft follow-up stacked on PR #684 exact head 7904d6439633cf25bc7159ee08a5ce650c9836af.
- No QA/Production database or Storage access or writes.
- No main changes, merge, deploy, reset or manual workflow dispatch.
- The new SQL is not in supabase/migrations; promotion requires review, exact hash approval and a new migration freeze.
- Final authenticated QA APP-01..APP-15 remains separate and is not claimed by this PR.

## Current-main referential-integrity follow-up

The proposed RPC now also validates every requested `document_id` against `documents.legacy_id` in the same workspace and condominium before idempotent success or writes. The link table has no foreign key to the legacy document ID, so this explicit guard prevents orphan links and cross-workspace/cross-condominium references. PGlite regressions cover missing, other-workspace and other-condominium IDs; the isolated PostgreSQL concurrency rehearsal mirrors the workspace/legacy-ID unique index. The proposal remains unapplied to QA and Production.
