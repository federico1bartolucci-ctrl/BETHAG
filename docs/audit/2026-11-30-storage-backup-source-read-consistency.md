# Prevent source-object replacement between Storage backup digest and upload reads

Date: 2026-11-30

## Finding

The bounded-memory backup computes a source object's SHA-256 with a first `GetObject`, then performs a second unconditional `GetObject` to stream the object to R2 under the digest-derived content-addressed key.

The old implementation compared the second response's `ContentLength` only when that field was present. A same-size source replacement between the digest and upload reads could therefore pass the length check. The R2 read-back digest would eventually detect the mismatch, but only after the bytes had already been written under a key derived from the first read. With Bucket Lock retention, that incorrect object could remain immutable and poison future reuse of that content-addressed generation.

## Reproduction

A deterministic fixture returned:
- first read: ETag `"source-etag-v1"`, length 12, VersionId `version-1`;
- second read: ETag `"source-etag-v2"`, length 12, VersionId `version-2`.

The previous upload path had no conditional request and accepted the equal byte length. The new regression models the S3 conditional GET response (HTTP 412) and verifies that the upload is not reached.

## Correction

- Pin the first source GET to the ETag from the listing with `If-Match`.
- Pin the second source GET to the ETag/VersionId returned by the digest read.
- Fail closed if neither a strong ETag nor a VersionId is available; `LastModified` alone is not a sufficiently strong identity validator.
- Compare ETag, VersionId, LastModified and ContentLength between the expected and returned object metadata.
- Fail closed with `STORAGE_SOURCE_OBJECT_CHANGED_DURING_BACKUP` before the content-addressed PutObject when the source identity or size changes.
- Preserve streaming; no full-object Buffer is introduced.

## Runtime regression

Added `scripts/test-storage-backup-source-read-consistency.mjs` to `npm test`, exactly once. It reproduces a same-size replacement, tests conditional `If-Match` rejection before upload, verifies a provider-returned metadata mismatch is rejected, and requires a strong ETag or VersionId when pinning a source read.

All tests use local deterministic fixtures. No Supabase, Cloudflare or R2 network calls are made.

## Dependency and safety

- Draft follow-up stacked on PR #731 exact head `127a38cd8fc641ad7dc2ea95caecb684b47b6680`.
- PR #732 independently modifies the same backup entrypoint for S3 client lifecycle handling; reconcile both changes before integration.
- No QA/Production access or writes.
- No R2 API calls or object writes.
- No SQL or migration changes.
- No main modification, merge, deploy, reset or manual workflow dispatch.

## CI evidence handling

The exact head and the corresponding automatic Build/PostgreSQL outcomes are maintained in the PR description, because any subsequent branch commit changes the SHA that must be certified. A PASS on an earlier head is never transferred to a later head. This audit note records the finding, reproduction, correction and regression contract; it is not itself a release certification.
