# 1 December 2026 — Supabase Storage restore object-key preflight

## Finding and reproduction

The streamed R2 manifest parser validated object keys for non-empty values, leading/trailing slashes, and backslashes, but it did not enforce Supabase Storage's accepted object-key character set.

The Supabase Storage S3 handler calls mustBeValidKey(Key) in both putObject and createMultiPartUpload. The current upstream implementation defines:

    const VALID_OBJECT_KEY = /^[A-Za-z0-9_/!.*'() &$=@;:+,?-]*$/

A manifest entry such as documents/bad#key.pdf, documents/bad%key.pdf, or documents/è.pdf passed BETHAG's prior parser but would be rejected by the target's S3 handler. If a valid entry preceded it, the restore could write the earlier object and then fail on the invalid key, leaving a partial target.

Upstream references reviewed at commit 7c863b4f0382b0254b8c824ee94826ed6857763b:
- src/storage/limits.ts: https://github.com/supabase/storage/blob/7c863b4f0382b0254b8c824ee94826ed6857763b/src/storage/limits.ts
- src/storage/protocols/s3/s3-handler.ts: https://github.com/supabase/storage/blob/7c863b4f0382b0254b8c824ee94826ed6857763b/src/storage/protocols/s3/s3-handler.ts

## Correction

- Validate each manifest key against the Supabase Storage object-key character class during manifest parsing.
- Retain BETHAG's stricter path restrictions (no leading slash, trailing slash, or backslash).
- Reject unsupported keys before any source blob staging or recovery-target write.
- Keep a valid punctuation/space fixture to ensure supported names are not over-rejected.

## Regression coverage

The existing scripts/test-storage-restore-manifest-store.mjs test is already registered exactly once in npm test. It now exercises a manifest with a valid first entry and an invalid later entry, simulates the Supabase S3 handler's rejection, and asserts that source reads and committed target writes both remain zero. Cases include #, %, and non-ASCII keys.

No SQL or migration changes. Tests use local fake clients only; no R2 or Supabase requests are made.

## Safety and verification

- Draft follow-up stacked on PR #751 exact head ee2721737601f5f75eb01319fc3bd7d06320dcb0.
- No QA/Production access or writes.
- No R2/Supabase API calls or object writes.
- No merge, deploy, reset, or manual workflow dispatch.
- Exact-head Build/npm test and PostgreSQL bootstrap must pass before this point is closed.
