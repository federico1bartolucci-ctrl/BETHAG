# 1 December 2026 — Bound manifest delimiter scanning depth

## Reproduction

The R2 restore manifest parser first isolates a complete object entry with `scanValueEnd()`. That function used an explicit delimiter stack but had no nesting limit. The subsequent `assertNoDuplicateJsonObjectKeys()` applied a 64-level limit only after the delimiter scan had already traversed the entire entry and allocated one stack item per nested object/array.

A local Node.js reproduction used a valid 200,039-byte entry containing 100,000 nested arrays. The delimiter scanner completed with a maximum stack depth of 100,001; only the later structural scan rejected the entry. This bypassed the intended early resource bound.

## Correction

- Introduce one shared `MAX_JSON_NESTED_DEPTH = 64` constant.
- Enforce the nested-container ceiling inside `scanValueEnd()`, before every delimiter-stack push.
- Reuse the same constant in `assertNoDuplicateJsonObjectKeys()`.
- Preserve the 1 MiB entry limit, 4 GiB manifest limit, streaming parser, disk-backed SQLite index and manifest v1 format.

## Runtime regression

Extended `scripts/test-storage-restore-manifest-store.mjs` with a 100,000-level nested-array entry whose complete manifest remains below the 1 MiB per-entry limit. The test asserts that rejection occurs from the delimiter-scanning guard, not only from the later structural scan. The existing test remains registered once in `npm test`.

## Safety

- Isolated branch stacked on PR #750 exact head `17a99b3c99b8daa977244636c2c97f33b8e114ad`.
- No R2, Supabase, QA or Production API calls.
- No Storage object writes or staging.
- No SQL or migration changes.
- No secrets or repository settings changes.
- No main modification, merge, deploy, reset or manual workflow dispatch.
- Exact-head Build and PostgreSQL CI required.
