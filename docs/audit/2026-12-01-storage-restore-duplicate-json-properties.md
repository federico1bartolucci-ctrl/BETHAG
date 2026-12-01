# 1 December 2026 — Reject duplicate JSON properties in R2 restore manifests

## Reproduction

The streaming restore parser isolated each manifest entry with scanValueEnd() and then called JSON.parse(entryText). JavaScript's JSON parser silently retains only the last value when an object repeats a property name. For example, an entry with metadata.origin set to both first and second becomes an object with only origin: second.

The existing case-insensitive metadata check ran after parsing and therefore could not detect exact duplicate names. The same ambiguity applied to repeated entry properties such as key, sha256, size, or blob_key. Escaped-equivalent property names (for example origin and its Unicode-escaped spelling) also collapse to the same decoded key.

## Correction

- Add a bounded JSON structural pre-scan for each entry before JSON.parse.
- Decode property-name string tokens and reject duplicates at every nested object level.
- Preserve the existing streaming parser, SQLite index, manifest byte limit, and 1 MiB per-entry limit.
- Reject nesting deeper than 64 levels before recursive scanning can consume excessive stack.
- Leave the existing top-level duplicate-property check unchanged.
- Do not change the manifest v1 format or npm test registration.

## Runtime regression

Extended scripts/test-storage-restore-manifest-store.mjs with deterministic fixtures for:
- duplicate entry-level key properties;
- duplicate exact nested metadata.origin properties;
- escaped-equivalent nested keys (origin and its Unicode-escaped spelling).

The fixtures calculate a matching SHA-256 metadata digest, so rejection is caused by duplicate-property validation rather than digest mismatch. The test is already registered exactly once in npm test.

## Safety and dependencies

- Isolated branch from PR #749 exact head d4848406620caa9c5e26ca7e8797dcf7fa02bd1e.
- No R2, Supabase, QA or Production API calls.
- No Storage object writes or staging.
- No SQL or migration changes.
- No secrets or repository settings changes.
- No main modification, merge, deploy, reset or manual workflow dispatch.
- Exact-head Build and PostgreSQL CI required.
- A real non-empty isolated restore remains pending.
