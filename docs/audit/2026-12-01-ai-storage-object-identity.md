# Reject same-size Storage object replacement during AI document ingestion

Date: 2026-12-01

## Finding

The AI document ingestion preflight reads authoritative Storage metadata with `.info(path)`, then creates a signed URL and downloads the object. The existing guard compares the streamed byte count with the earlier metadata size.

A same-size replacement between the metadata read and the signed-URL GET therefore passes the size comparison. The AI pipeline can analyze bytes from a different object generation than the one whose metadata was preflighted.

This is the explicitly recorded residual limitation from PR #738: metadata lookup and signed-object GET are not an atomic snapshot.

## Reproduction

A deterministic runtime fixture returns:
- `.info()`: size 4, ETag `"source-etag-v1"`;
- signed GET: a different four-byte body, ETag `"source-etag-v2"`.

The previous implementation compared only the size and accepted the response. The corrected implementation rejects the response with HTTP-style status 409 before acquiring a stream reader, consuming body bytes or constructing a Blob.

Additional fixtures verify that a missing metadata ETag or missing response ETag fails closed and cancels the response body.

## Correction

- Require a non-empty, strong ETag from the authoritative `.info()` result before creating a signed URL.
- Read the ETag from the signed GET response and normalize optional surrounding quotes.
- Reject weak, malformed or missing ETags.
- Compare the response ETag with the metadata ETag before reading any body bytes.
- Return `AI_DOCUMENT_STORAGE_OBJECT_CHANGED` (409) on mismatch.
- Return `AI_DOCUMENT_STORAGE_IDENTITY_UNAVAILABLE` (502) when either side lacks a usable ETag.
- Cancel the response body on identity failure.
- Preserve the existing size preflight, streamed byte caps, aggregate limit, abort propagation and deadline handling.

ETag is used as an object-generation validator here, not as a substitute for the existing SHA/content integrity checks elsewhere in BETHAG.

## Runtime regression

Extended the existing `scripts/test-ai-document-storage-size-preflight.mjs`, already registered exactly once in `npm test`.

Coverage includes:
- same-size replacement with a changed ETag;
- rejection before stream consumption and Blob creation;
- response-body cancellation on mismatch;
- missing metadata ETag rejected before signed-URL creation;
- missing response ETag rejected before stream consumption;
- existing size mismatch, per-file and aggregate byte limits;
- existing caller-disconnect propagation through Storage metadata and signed-URL operations.

All tests use local deterministic fixtures. No live Supabase, OpenAI, QA, Production or R2 requests are made.

## Dependency and integration

- Draft follow-up stacked on PR #740 exact head `e810131db0134ec7becefd28f30ddc182a2756f6`.
- Extends the residual limitation documented in PR #738; does not rewrite #738, #739 or #740.
- PR #741 solves the analogous source-object identity race in the R2 backup path, but it is a separate S3 backup implementation and is not duplicated here.

## Safety

- No schema or migration changes.
- No QA or Production access/writes.
- No live Storage or OpenAI calls.
- No main modification, merge, deploy, reset or manual workflow dispatch.
- Draft only; exact-head Build and PostgreSQL CI are required before certification.

## Additional finding — malformed strong ETag accepted

During follow-up review, the normalizer was found to reject only CR and LF. It still accepted other values that are not valid entity-tag opaque characters, including NUL, HTAB, other C0 controls, space, DEL and an embedded double quote.

A deterministic regression was added to the existing Storage preflight runtime test. It demonstrates that malformed metadata ETags previously passed identity validation, caused signed-URL creation and reached the download path instead of failing closed. A second fixture verifies that malformed response ETags are rejected before acquiring a stream reader and that the response body is cancelled.

The normalizer now enforces the RFC 9110 entity-tag character set (%x21, %x23-7E and obs-text), while preserving valid quoted and unquoted strong ETags. The same normalizer is used for both Storage metadata and the signed GET response.

The regression remains in `scripts/test-ai-document-storage-size-preflight.mjs`, already registered once in `npm test`. The final correction must be certified on the exact new PR head by both Build and PostgreSQL bootstrap.