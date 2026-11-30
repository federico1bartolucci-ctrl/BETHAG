# AI Storage size preflight and bounded streaming

Date: 2026-11-30

## Reproduced defect

Both active AI Edge Functions checked `blob.size` against the 50 MiB per-file and 100 MiB aggregate limits only after calling Supabase Storage `.download()`. The SDK materializes the response as a Blob before returning it. A stored object larger than the configured limit could therefore be fully downloaded and buffered before the server rejected it.

The client-provided file metadata is not authoritative and is not used for this check.

## Correction

- Read the authoritative object size with Supabase Storage `.info(path)` before issuing a download.
- Reject invalid metadata, per-file overflow and aggregate overflow before creating a signed URL.
- Download through a short-lived signed URL using the existing shared AI deadline-aware fetch.
- Consume the response body as a stream and enforce the per-file and aggregate byte limits against actual bytes.
- Cancel the response stream immediately when the actual byte limit is exceeded.
- Compare the final streamed byte count with the preflight metadata size; reject an object whose size changed during preparation.
- Create the Blob only after the stream has completed within the limits.
- Pass the incoming request AbortSignal to the signed-object fetch so client disconnects can cancel the read.

Both `bethag-ai-document` and `bethag-ai-condominium` use the shared helper. Neither calls Storage `.download()` for AI document ingestion.

## Runtime regression

`scripts/test-ai-document-storage-size-preflight.mjs` is registered exactly once in `npm test`. It covers:

- oversized metadata rejected before signed URL creation or object fetch;
- aggregate overflow rejected before signed URL creation;
- invalid or unavailable Storage metadata fails closed;
- signed URL and download transport failures;
- actual streamed bytes exceeding the remaining aggregate budget cancel the stream;
- object size changing between metadata preflight and download is rejected;
- valid streamed object produces a Blob only after byte and metadata checks;
- both Edge Functions use the bounded helper before OpenAI upload.

All tests use local fake Storage results, signed URLs and ReadableStreams. No Supabase or OpenAI API request is made.

## Residual limitation

The preflight metadata read and the subsequent signed-object GET are not an atomic Storage snapshot. If an object is replaced between those calls with a different object of the same size, the size comparison cannot detect the content change. The byte limit still applies to the actual stream, so this race cannot cause an oversized Blob to be materialized. Content identity/version pinning is a separate follow-up and is not claimed as solved here.

## Safety

- Isolated draft stacked on PR #737 exact head `40d8056c85854e7e986763f582e31c2da6b71a5b`.
- No schema or migration changes.
- No QA or Production access/writes.
- No external Supabase or OpenAI API calls.
- No main modification, merge, deploy, reset or manual workflow dispatch.
