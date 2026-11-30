# Storage restore manifest and metadata memory — 30 November 2026

## Finding

The restore path read the complete R2 manifest with transformToByteArray(), parsed it into manifest.objects, and then created additional arrays, Maps and Sets for staging, expected keys and target inventory. The backup candidate permits a disk-streamed manifest up to 4 GiB, so the restore side could still allocate several times the manifest size plus per-object JavaScript objects and exhaust the runner before restore began.

## Reproduction

The runtime regression supplies a chunked manifest stream with transformToByteArray() configured to throw. It feeds thousands of entries through the parser, verifies the exact raw-byte SHA-256, checks the disk-backed lookup and iteration APIs, and exercises source staging, target preflight, resume bookkeeping and final inventory without building a manifest object array or target-key Set.

The previous restore reader necessarily called transformToByteArray() and JSON.parse() on the entire body. The previous target inventory retained the complete target list and an expected-key Map/Set.

## Correction

- Stream the manifest body and compute SHA-256 while parsing one object entry at a time.
- Require the backup writer's lowercase SHA-256 object metadata and validate optional metadata format.
- Validate the v1 envelope, object_count, safe source keys, duplicate keys, blob-key prefix/hash relation, digest and size before any blob read.
- Store manifest entries and staged paths in a temporary SQLite database with an 8 MiB page cache.
- Stage source blobs sequentially to private files before target writes.
- Store existing target keys in SQLite and stream target inventories for preflight and final completion verification.
- Keep array-based helper compatibility only for small deterministic unit fixtures; the production restore path uses the disk-backed store.
- Close the database and remove temporary state on success or failure.

## Runtime regressions

scripts/test-storage-restore-manifest-store.mjs is registered exactly once in npm test. It covers chunk boundaries, large multi-entry manifests, digest mismatch, missing/malformed digest metadata, duplicate and folder-marker keys, malformed JSON, object-count mismatch, entry/manifest limits, disk-backed lookup/iteration, staging, partial-target resume and final target verification.

## Safety and limits

- No SQL or migration changes.
- No R2 API calls or object writes.
- No Supabase QA/Production access or writes.
- No merge, deploy, reset or manual workflow dispatch.
- Node 24 is required for node:sqlite.
- A real non-empty isolated restore drill remains pending.
