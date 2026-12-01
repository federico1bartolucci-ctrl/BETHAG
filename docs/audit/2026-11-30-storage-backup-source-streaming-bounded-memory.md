# Storage backup source streaming and bounded memory

Date: 2026-11-30

## Finding

The R2 backup path used `transformToByteArray()` for each Supabase source object, then copied the returned bytes into a Buffer. The read-back verifier used the same full-object materialization for each R2 blob. Peak memory therefore scaled with the largest object, with an additional Buffer copy during source ingestion. A sufficiently large Storage object could exhaust the backup runner before the snapshot manifest was written.

The existing R2 restore streaming work (#702) addressed target verification during restore; it did not change the separate source-backup path.

## Reproduction

A streaming-only SDK body exposing an async iterator but no usable `transformToByteArray()` was rejected by the previous backup blob-integrity helper. The previous source path explicitly called `transformToByteArray()` and wrapped the entire result in a Buffer.

The regression now feeds the helper multiple chunks and a `transformToByteArray()` trap that throws if called. The new digest and read-back paths consume every chunk without invoking full-object materialization.

## Correction

- Add `readBlobBodyDigest()` to hash byte chunks incrementally and count bytes with a safe-integer guard.
- Reuse the streaming digest for R2 blob read-back verification.
- For a new content-addressed blob, fetch the source a second time after the digest is known and pass its readable body directly to `PutObjectCommand` with the measured `Content-Length`.
- Keep the source metadata from the first digest pass for the manifest; the existing source-bucket signature recheck remains in place.
- Keep the small JSON manifest read-back buffered; this is metadata, not a Storage object body.
- Extend the existing blob-integrity runtime regression and R2 source-contract checks. The blob-integrity test was already registered exactly once in `npm test`; no duplicate test command was added.

## Limits

This bounds memory by stream chunk size for source hashing, R2 upload and blob read-back. It does not add multipart upload; objects larger than the S3-compatible provider's single-PUT limit still require a separate multipart uploader and fail rather than being buffered.

## Safety

- Isolated branch from main `43cce7a09de8e9cc535f2fdb82b9bc12dbebe064`.
- No R2 API calls or object writes.
- No Supabase QA/Production access or writes.
- No SQL or migration changes.
- No main modification, merge, deploy, reset or manual workflow dispatch.
