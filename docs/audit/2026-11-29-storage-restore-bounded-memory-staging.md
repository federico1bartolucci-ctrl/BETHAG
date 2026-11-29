# R2 restore: bound memory while verifying source blobs

Date: 2026-11-29

## Finding

The restore entry point downloaded every source blob, converted it to a Buffer, and retained all buffers in a verified array until the complete source pass ended and the target restore began. Peak retained payload memory therefore grew with the sum of all object sizes, not with one object at a time. A multi-gigabyte Storage snapshot could exhaust the Node runner's memory before any target write, even though each individual object was valid.

## Reproduction

The runtime regression uses three independent 1 MiB source objects and verifies:

1. Source objects are read and hash/size-verified sequentially.
2. The staging descriptors contain file paths and manifest metadata, not retained payload Buffers.
3. All source verification finishes before the target client receives its first PUT, preserving the all-source preflight invariant.
4. Target PUTs consume one staged file at a time and each is followed by read-after-write verification.
5. A corrupt later source blob aborts staging and removes the temporary directory before the caller can begin target writes.

The previous eager-array strategy retained all three payload buffers simultaneously; the new strategy stores verified bytes on private temporary disk.

## Correction

- Stream each R2 GetObject body through a SHA-256/byte-count Transform into a mode-0600 temporary file.
- Create the staging directory with the platform's private temporary-directory permissions.
- Calculate the total manifest byte size safely and compare it with available temporary disk space before downloading blobs.
- Verify every source blob before target preflight or target writes.
- Upload staged files as Node read streams, one at a time.
- Keep the existing target read-after-write and final target SHA-256/size/metadata checks.
- Remove the staging directory before printing RESTORE_VERIFIED or DRY_RUN_PASS; cleanup failure prevents a success result.

## Runtime regression

Added scripts/test-storage-restore-staging.mjs, registered exactly once in npm test.

It exercises streaming source reads, private staging files, all-source-before-target ordering, one-at-a-time target uploads, byte equality, corruption rejection and cleanup after failure.

## Limits

The temporary filesystem must have free space at least equal to the manifest's total object size. The preflight is a point-in-time capacity check; another process can consume disk afterward, in which case staging fails and cleans up without starting target writes. Target read-after-write/final verification continues to buffer one target object at a time, so memory use is bounded by the largest individual target object rather than by the total snapshot.

## Scope and safety

- Stacked on PR #699 exact head e8a46272340c9a00b308e77657cacffbadf7017b.
- No SQL or migration changes.
- No R2 API writes or object changes.
- No Supabase QA/Production access or writes.
- No merge, deploy, reset or manual workflow dispatch.
