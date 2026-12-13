# R2 restore target verification — streaming SHA-256

Date: 29 November 2026

## Finding

The restore path had already moved source blobs to private disk staging, but target verification still used `transformToByteArray()` in `restore-supabase-storage-from-r2.mjs`. The resume preflight, per-object read-after-write check and final completion pass therefore materialized each entire target object in a Buffer. Total-snapshot memory was bounded, but peak memory still scaled with the largest individual target object. A sufficiently large Storage object could exhaust the runner during verification even though source staging and uploads were streamed.

## Reproduction

Extended the existing `scripts/test-storage-restore-resume.mjs` runtime regression:

- Feed the verifier an async iterable that emits 32 chunks of 64 KiB.
- Expose a `transformToByteArray()` method that throws if invoked.
- Verify the returned SHA-256 and byte count match the streamed payload.
- Verify all 32 chunks are consumed and byte-array materialization is never called.
- Convert the fake target responses in the resume and staging integration tests to real Node readable streams, exercising preflight, read-after-write and final inventory through the production streaming verifier.

The old target reader required `transformToByteArray()` and would fail the regression rather than stream the object.

## Correction

- Add `readBodyDigest()` to `scripts/storage-restore-target-inventory.mjs`.
- Consume Node/Web async-iterable response bodies incrementally.
- Update SHA-256 and a safe-integer byte counter per chunk.
- Reject non-streaming response bodies rather than silently falling back to full-object buffering.
- Use the streaming digest for existing-target resume checks, post-PUT read-after-write verification and final completion verification.
- Keep manifest JSON parsing buffered; the manifest is metadata, while Storage object bodies are streamed.
- Update the restore entry point, resume/staging runtime tests and R2 source-contract test.
- Update `docs/STORAGE_BACKUP_R2.md`.

## Runtime regression

The existing `scripts/test-storage-restore-resume.mjs` remains registered exactly once in `npm test`. It now proves incremental hashing and asserts that `transformToByteArray()` is not called. The existing staging integration test now uses readable streams for target verification. No duplicate test command was added.

## Scope and safety

- No SQL or migration changes.
- No R2 API writes or object changes.
- No Supabase QA/Production access or writes.
- No main changes, merge, deploy, reset or manual workflow dispatch.
- The final verifier remains a last integrity check, not a lock against another actor modifying the target bucket after the check. The recovery target must remain isolated and exclusive during restore.
- A real non-empty isolated restore drill remains required.
