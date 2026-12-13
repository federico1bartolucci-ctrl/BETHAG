# 1 December 2026 — Bound R2 restore S3 transport requests

## Reproduction

The restore entry point constructed the R2 source S3 client and the optional recovery Supabase S3 client without a custom Node.js request handler. The restore lifecycle correctly destroyed both clients on success and failure, and the Cloudflare jurisdiction lookup already had a 30-second fetch/body deadline, but S3 connection establishment and idle socket behavior remained on SDK defaults.

A stalled connection or idle S3 response stream could therefore wait on an SDK default rather than an explicit restore policy. These options do not impose a total wall-clock limit on a stream that continues to deliver data. The backup utility already configured a 10-second connection timeout and 30-minute request/socket windows for large Storage transfers; the restore path was inconsistent.

## Correction

- Add `scripts/storage-restore-s3-request-handler.mjs` as the single source of restore S3 transport options.
- Configure a 10-second connection timeout.
- Configure 30-minute request and idle-socket windows, retaining a generous transfer window for large objects and matching the backup policy.
- Apply a fresh options object to both the R2 source client and the separate recovery Supabase client.
- Keep the existing Cloudflare jurisdiction deadline and client-lifecycle cleanup behavior unchanged.

## Regression coverage

Added `scripts/test-storage-restore-s3-request-timeouts.mjs`, registered exactly once in `npm test`.

The test verifies:
- both S3 client factories use the shared request-handler options;
- connection, request and socket timeout values are explicit;
- each factory receives a fresh options object;
- the regression is registered exactly once.

The test is local and does not create S3 clients or contact R2, Supabase, QA or Production.

## Dependency and safety

- Draft stacked on PR #733 exact head `effc30fddc76445c0aea1256aff172d509494067`.
- PR #734 covers the separate Cloudflare control-plane fetch/body deadline; this change covers the S3 transport clients.
- No SQL or migration changes.
- No QA/Production access or writes.
- No R2/Supabase API calls or object writes.
- No secrets or repository settings changes.
- No merge, deploy, reset or manual workflow dispatch.
- Exact-head Build and PostgreSQL CI required.
- A real non-empty isolated R2-to-Supabase restore remains pending.


## Workflow safety correction — 13 December 2026

The restore integrity workflow is configured for manual `workflow_dispatch` only. The previous push-to-main trigger was removed so a code merge cannot automatically initiate real R2 reads. The workflow remains dry-run-only and was not dispatched during this work.
