# Storage Retry-After concurrency and bounded-cache overflow

Date: 2026-12-13

## Findings

The Storage SDK bridge captured Retry-After headers into a FIFO queue per object path. Concurrent DELETE requests for the same path can have their response bodies parsed out of order; the first SDK error could consume the other request's header and associate a shorter delay with the request that received a longer server deadline.

The bridge also evicted the oldest path when its bounded 512-path map filled. An evicted entry could still represent an active Retry-After deadline, allowing a later cleanup retry to occur too early.

## Correction

- Parse both delta-seconds (including fractional seconds) and HTTP-date Retry-After values into absolute deadlines.
- Keep the strongest outstanding deadline per path rather than consuming FIFO entries.
- Retain each entry until after its server deadline plus a bounded expiry window.
- On 512-path map overflow, preserve the strongest evicted active deadline in one conservative fallback. It may delay unrelated cleanup while overflow is active, but cannot permit an early retry.
- Return the remaining delay in seconds through the existing `readStorageRetryAfter()` contract.
- Keep capture restricted to DELETE requests for the `bethag-documents` bucket.

## Regression coverage

- Updated `scripts/test-storage-sdk-retry-after-bridge.mjs` to validate the current bridge through the actual Supabase Storage SDK and temporary cleanup helper.
- Added `scripts/test-storage-retry-after-concurrent-same-path.mjs` to reverse response-body completion order for concurrent same-path requests and verify the strongest deadline remains enforced.
- Added `scripts/test-storage-retry-after-capacity-overflow.mjs` to fill 513 unique paths, evict an active deadline, and verify conservative fallback and bounded expiry.
- Registered all three tests exactly once in `npm test`.

## Integration and safety

Reconstructed directly on current `main` after PR #676 (merge `344f9db216fb1dfba01382b297bec09373673cf2`). The earlier bounded-cleanup/backoff and SDK header bridge behavior already present on `main` is retained; only concurrency association and overflow preservation are added.

No schema/migration changes. No QA/Production access or writes. No live Storage/R2 operations, deployment, reset or manual workflow dispatch.
