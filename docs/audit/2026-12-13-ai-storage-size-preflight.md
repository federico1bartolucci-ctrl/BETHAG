# AI Storage download size preflight and streaming — 2026-12-13

## Audit finding

Both AI Edge Functions enforced the 50 MiB per-file and 100 MiB aggregate limits only after Supabase Storage `.download()` had returned a fully materialized Blob. An oversized stored object could therefore be downloaded and buffered before the server rejected it.

## Correction

- Read authoritative object metadata with Storage `.info(path)` before creating a signed URL.
- Reject invalid metadata, per-file overflow and aggregate overflow before fetching object bytes.
- Download through a short-lived signed URL using the existing shared AI deadline-aware fetch.
- Stream the response body and enforce per-file and aggregate limits against actual bytes.
- Cancel the stream as soon as actual bytes exceed either limit.
- Compare streamed bytes with preflight metadata size and reject a size change.
- Construct a Blob only after the stream completes within the configured limits.
- Pass the incoming request AbortSignal to the signed-object fetch.
- Remove Storage `.download()` from both AI document-ingestion handlers.

## Regression coverage

`scripts/test-ai-document-storage-size-preflight.mjs` covers metadata rejection before signed download, aggregate preflight, invalid/unavailable metadata, signed URL and transport failures, actual streamed-byte overflow with cancellation, object-size changes and wiring in both Edge Functions. Existing request-limit, workspace-plan and request-body ordering tests were updated to require bounded streaming after request validation and authorization/plan gates, with no legacy `.download()` path.

All tests use local fake Storage results, signed URLs and ReadableStreams. No external Supabase or OpenAI API requests are made.

## Integration status

PR #737 has been merged into `main` as `123e513b218152faf6e46d93b8032db2bb7f16c4`. This follow-up is reconstructed directly on that current main commit.

The branch now targets current `main` directly. Exact-head CI is pending on this updated base. Authenticated Final QA APP-01..APP-15 is not certified by this change.

## Residual limitation

The metadata read and subsequent signed-object GET are not an atomic Storage snapshot. A same-size object replacement between those calls is not detected by size comparison. The actual byte stream remains hard-capped, so this race cannot create an oversized Blob. Content identity/version pinning remains a separate follow-up.

## Safety

- No database schema or migration changes.
- No QA or Production access/writes.
- No external Supabase or OpenAI API calls.
- No deployment, reset or manual workflow dispatch.