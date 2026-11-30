# Fail closed on inconsistent Storage backup listing KeyCount

Date: 2026-11-30

## Finding

The shared `scripts/storage-backup-list-all.mjs` paginator validated `IsTruncated`, continuation tokens, `Contents` shape and duplicate keys, but ignored the S3-compatible response's optional `KeyCount` field.

A malformed final page such as:

```json
{"IsTruncated":false,"KeyCount":1,"Contents":[]}
```

was accepted as a complete empty inventory. The old paginator returned `[]` even though the response explicitly reported one key. The same gap allowed a non-empty `Contents` array paired with `KeyCount: 0`, and invalid/out-of-range counts.

For the R2 backup, a false-empty source inventory can produce an incomplete snapshot manifest. A false-empty destination inventory can also make existing blobs appear absent and trigger unnecessary writes.

## Reproduction

A deterministic Node.js fake S3 client returned `IsTruncated: false`, `KeyCount: 1`, and `Contents: []`.

- Previous implementation: returned an empty array — reproduced.
- Corrected implementation: rejects the page with `inconsistent KeyCount metadata`.

The same regression covers mismatched counts in both directions, negative, fractional, string, null and over-1,000 values, plus valid empty and populated pages.

## Correction

- Reject a page whose `Contents` is not an array or exceeds the requested 1,000-key maximum.
- When `KeyCount` is present, require a safe integer from 0 through 1,000 exactly equal to `Contents.length`.
- Preserve valid empty responses, including S3-compatible providers that omit optional `KeyCount` and `Contents` on an empty final page.
- Preserve existing continuation-token, duplicate-key and page-shape checks.

## Regression

Extended the existing `scripts/test-storage-backup-list-pagination.mjs`, which is already registered exactly once in `npm test`.

Coverage includes the old false-empty behavior, both directions of KeyCount mismatch, invalid/out-of-range counts, valid empty pages, valid populated pages, and existing pagination failures.

## Safety

- Isolated branch from current main `43cce7a09de8e9cc535f2fdb82b9bc12dbebe064`.
- No R2 API calls or object writes.
- No Supabase QA/Production access or writes.
- No SQL or migration changes.
- No main modification, merge, deploy, reset or manual workflow dispatch.


## Additional finding — unbounded unique-token pagination

The first correction rejected repeated continuation tokens, but it did not bound the number of pages. A malformed or faulty S3-compatible endpoint could return a new, unique `NextContinuationToken` on every truncated page. Because every token was different, cycle detection never fired; the paginator could continue issuing requests and accumulating object metadata indefinitely.

### Reproduction

A deterministic fake client returned three truncated empty pages with distinct continuation tokens, followed by a final page.

- Previous paginator: consumed all four pages and returned an apparently complete empty inventory; it had no page-count ceiling.
- Corrected paginator: with a test limit of two pages, stopped after exactly two requests and failed closed before requesting page three.

The regression also rejects invalid limits: zero, negative, fractional, over the hard ceiling, and unsafe integers.

### Correction

- Add a hard production ceiling of 10,000 pages.
- Check the limit before each network request.
- Keep a smaller injectable limit only for deterministic runtime testing; production callers use the hard default.
- Preserve existing token-cycle, `KeyCount`, page-shape and duplicate-key checks.

The existing pagination runtime test is extended and remains registered exactly once in `npm test`.
