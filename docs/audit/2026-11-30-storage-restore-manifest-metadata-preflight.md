# Storage restore manifest metadata preflight

**Date:** 30 November 2026  
**Scope:** R2-to-Supabase Storage restore candidate, stacked on PR #743.

## Finding and reproduction

The streamed manifest parser validated `entry.metadata` only as a non-array object. It did not validate metadata values, case-insensitive duplicate keys, optional HTTP metadata field types, or the `expires` value before staging and restore.

The restore target comparison validates those fields only after a target object has been written (or when an existing object is inspected). On an empty recovery target, malformed metadata could therefore pass manifest parsing and source staging, reach a `PutObject`, and fail only during read-after-write verification. Earlier objects in the same restore could already have been written.

The runtime fixture models a manifest with `metadata: { origin: 42 }`, a valid source blob and an initially empty target. Before the fix, the manifest parser accepted the entry; staging and target restore proceeded until metadata comparison failed after the write. The regression asserts the failure occurs before any source blob read or target write.

## Correction

- Validate optional `content_type`, `cache_control`, `content_disposition`, `content_encoding`, and `content_language` as strings or null.
- Validate `expires` as a canonical ISO-8601 UTC timestamp or null; reject impossible calendar dates that JavaScript Date would otherwise normalize.
- Validate every user metadata value as a string.
- Reject blank user metadata keys and case-insensitive duplicate keys.
- Perform all checks while parsing each manifest entry, before the manifest store is returned and before staging or target writes.

## Regression

Extended `scripts/test-storage-restore-manifest-store.mjs`, already registered once in `npm test`.

Coverage includes:
- non-string user metadata value;
- duplicate case-insensitive metadata keys;
- non-string Content-Type and Cache-Control;
- numeric, malformed and impossible calendar expiry values;
- end-to-end ordering assertion that invalid metadata causes zero source blob reads and zero recovery-target writes.

## Safety

- Isolated branch from PR #743 exact head `1266b685cc8d891fc013bd18293b9bf3cb8d8b02`.
- No SQL or migration changes.
- No R2, Supabase, QA or Production API calls.
- No object writes.
- No merge, deploy, reset or manual workflow dispatch.
- Exact-head Build and PostgreSQL CI are the remaining certification gates.
- Real non-empty isolated restore drill remains pending.
