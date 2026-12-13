# R2 restore object-key validation

**Date:** 1 December 2026  
**Scope:** streamed manifest parsing and exported restore-target helpers.

## Finding

The streamed manifest parser and the exported target-inventory compatibility helpers used different object-key checks. Leading/trailing slashes and backslashes were rejected, but dot segments and empty internal path segments could pass, including `documents/../private.pdf`, `documents/./file.pdf` and `documents//file.pdf`. Array-mode callers could also pass characters outside Supabase Storage's accepted object-key set, such as `#`, `%` and non-ASCII characters.

An unsafe key could therefore survive one entry path and reach a later target listing or `PutObjectCommand`.

## Correction

- Export a single `isValidSupabaseStorageObjectKey()` predicate from the manifest-store module.
- Keep the predicate aligned with Supabase Storage's supported character set.
- Reject leading/trailing separators, backslashes, empty path segments, exact `.`/`..` segments and ASCII control characters.
- Reuse the predicate during streamed manifest parsing and array-mode target preflight.
- Prevalidate all array-mode verified objects before the first target write; retain a per-item fail-closed check for async iterables.

## Regression coverage

- Streamed manifest tests reject dot segments, empty path segments and control characters.
- Target preflight rejects invalid array-mode keys before issuing any target-list request.
- Array-mode `restoreMissingObjects()` rejects invalid verified keys before the first `PutObjectCommand`.
- Contract tests assert both restore helper paths use the shared predicate.

All tests are registered in the existing `npm test` suite; no duplicate script registration.

## Safety

- No database schema or migration changes.
- No R2, Supabase, QA or Production API calls.
- No object writes or restore execution.
- No secrets or repository settings changed.
- No deployment, reset or manual workflow dispatch.
- A real non-empty isolated R2-to-Supabase restore remains a separate release gate.