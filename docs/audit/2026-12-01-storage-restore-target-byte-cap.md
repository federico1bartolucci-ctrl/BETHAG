# 1 December 2026 — Bound R2 restore target verification by manifest size

## Reproduction

The R2 restore target inventory streamed and SHA-256 hashed every existing target object before comparing the actual byte count with the selected manifest entry. The read-after-write and final completion verification paths used the same unbounded digest reader.

A target bucket containing an unexpectedly large or corrupted object under a key present in the manifest could therefore cause the restore to download and hash the entire object before rejecting the size mismatch. This was bounded by streaming memory, but not by the manifest-declared per-object size, so an object much larger than the expected snapshot entry could consume unnecessary network time and extend the restore operation.

The source staging path already enforced the manifest byte ceiling (PR #753); the target verification paths did not.

## Correction

- Extend `readBodyDigest()` with an optional, validated `maxBytes` ceiling.
- Calculate each incoming chunk's byte length and reject it before hashing when it would exceed the expected size.
- Check a present S3 `ContentLength` against the manifest before consuming the response body.
- Apply the same bounded digest helper to existing-target preflight, read-after-write verification and final target inventory verification.
- Preserve streaming SHA-256 calculation and avoid buffering complete objects.

## Regression coverage

Added `scripts/test-storage-restore-target-byte-cap.mjs`, registered exactly once in `npm test`.

Coverage includes:
- an oversized stream stops before the next chunk is requested;
- a mismatched `ContentLength` is rejected before the body is consumed;
- existing-target preflight enforces the limit when `ContentLength` is absent;
- read-after-write verification checks the declared length before reading;
- final target inventory verification enforces the streaming ceiling;
- negative, fractional, non-finite and infinite limits are rejected before stream consumption.

All cases use local fake S3 clients and deterministic streams. No R2, Supabase, QA or Production requests are made.

## Dependency and safety

- Draft stacked on PR #753 exact head `3e3c678782fd0693e1f9b2d1daeb4b1df374e3c8`.
- PR #702 already covers streaming target verification; this change adds a separate per-object byte ceiling and early ContentLength rejection.
- No SQL or migration changes.
- No QA/Production access or writes.
- No R2/Supabase API calls or object writes.
- No secrets or repository settings changes.
- No merge, deploy, reset or manual workflow dispatch.
- Exact-head Build and PostgreSQL CI required.
- A real non-empty isolated R2-to-Supabase restore remains pending.
