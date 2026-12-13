# Document metadata-only concurrent edit guard

Date: 2026-12-13

## Finding

A compare-and-swap on only `file_path` (or legacy JSON `storagePath`) prevents stale forms from restoring an obsolete Storage pointer, but does not protect metadata-only edits that keep the same path. Two sessions could read the same document, edit different metadata and both pass the old predicate; the later write silently overwrites the earlier one.

Affected values include top-level `title`, `category`, `status` and the complete JSONB `data` payload.

## Correction

- Retain workspace, legacy ID, condominium ID and Storage-path predicates.
- Compare the observed top-level title, category and status, including null values.
- Compare the full observed JSONB payload using PostgREST JSON equality.
- Preserve the legacy `file_path IS NULL` fallback and `data->>storagePath` version check.
- Return `DocumentEditConflictError` when the observed snapshot is no longer current.
- When a stale replacement is rejected, compensate only its newly uploaded object; preserve the winning database pointer.

No schema or migration change is required.

## Regression

`scripts/test-document-save-concurrent-replacement.mjs` reproduces the old metadata lost-update, proves exactly one concurrent writer succeeds with full-row CAS, and retains coverage for concurrent file replacement, stale pointer restoration, upload compensation, legacy rows and condominium moves.

## Integration and safety

Reconstructed directly on current `main` after PR #692. No QA/Production database or Storage access/writes, no schema/migration changes, no deployment or reset.
