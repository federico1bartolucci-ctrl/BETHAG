# Storage restore metadata HTTP-header preflight

**Date:** 1 December 2026  
**Scope:** R2-to-Supabase Storage restore candidate, stacked on PR #744.

## Finding and reproduction

PR #744 validates metadata values as strings and rejects case-insensitive duplicate keys, but it does not validate whether those strings can be serialized as HTTP headers by the Node S3 client.

A manifest entry with a user metadata key such as `bad key` passes the existing non-empty-key check. Node's HTTP header validator rejects the resulting `x-amz-meta-bad key` name with `ERR_INVALID_HTTP_TOKEN`. Likewise, CR/LF or NUL in user metadata values or optional content-header values is rejected during request serialization.

Because restore writes objects sequentially, an invalid header on a later manifest entry could fail at PutObject after earlier objects have already been written. The previous manifest parser also accepted `expires: ""`, although the backup writer emits `null` for absent Expires and canonical ISO-8601 UTC for present values.

## Correction

- Validate Content-Type, Cache-Control, Content-Disposition, Content-Encoding and Content-Language values with Node's `validateHeaderValue`.
- Validate every user metadata key as an `x-amz-meta-*` HTTP header name.
- Validate user metadata values with Node's HTTP header-value validator.
- Reject empty-string Expires; only null/omitted or canonical ISO-8601 UTC values are accepted.
- Perform all checks during manifest parsing, before source staging and target writes.

## Regression

Extended `scripts/test-storage-restore-manifest-store.mjs`, already registered once in `npm test`.

Coverage includes:
- whitespace and colon in user metadata header names;
- CR/LF in user metadata values;
- CR/LF in each of the five optional content-header values;
- empty-string Expires;
- end-to-end assertion that an invalid metadata header causes zero source reads and zero recovery-target writes.

## Safety

- Isolated branch from PR #744 exact head `34aafc475c68fb40bd25ce14c2c9018ea2d65fdc`.
- No SQL or migration changes.
- No R2, Supabase, QA or Production API calls.
- No object writes.
- No main changes, merge, deploy, reset or manual workflow dispatch.
- Exact-head Build and PostgreSQL CI required before closure.
- Real non-empty isolated restore drill remains pending.
