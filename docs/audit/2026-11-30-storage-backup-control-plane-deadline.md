# Bound Cloudflare Storage backup control-plane requests

Date: 2026-11-30

## Finding

The R2 backup preflight made three Cloudflare control-plane requests with direct `fetch()` calls:

- bucket metadata / jurisdiction;
- Bucket Lock configuration;
- lifecycle configuration.

None had a request deadline or AbortSignal. The backup GitHub Actions job has a 45-minute job timeout, so a stalled Cloudflare request could hold the protected backup job for a large portion of that window. The restore jurisdiction lookup already had a bounded request through PR #733; the backup path did not.

The timeout must include response-body consumption, not just receipt of headers, because `response.json()` can also remain pending.

## Correction

- Extract the deadline implementation into shared `scripts/storage-control-plane-request.mjs`.
- Apply the same helper to all three backup control-plane calls.
- Keep each JSON body read inside the deadline callback.
- Keep the restore compatibility export from `storage-restore-client-lifecycle.mjs`, delegating to the shared helper.
- Use a 30-second default and reject configured values outside 1–120,000 milliseconds.
- Abort the fetch on timeout and report a stable `STORAGE_CONTROL_PLANE_HTTP_TIMEOUT` error.
- Preserve ordinary transport errors and the existing lifecycle JSON parse fallback.

## Regression coverage

Added `scripts/test-storage-backup-control-plane-deadline.mjs` and registered it exactly once in `npm test`.

The test covers:
- all three backup preflight requests wired through the shared helper;
- no remaining direct awaited Cloudflare fetch in the backup script;
- stalled request aborted at the deadline;
- response body that stalls after headers aborted at the same deadline;
- successful response and JSON body preserved;
- ordinary transport error not mislabeled as timeout;
- invalid/unbounded timeout values rejected before fetch;
- restore jurisdiction lookup continues to use the shared implementation.

All tests use injected fake fetch implementations; no Cloudflare, R2 or Supabase network calls are made.

## Dependency

This Draft PR is stacked on PR #733 exact head `effc30fddc76445c0aea1256aff172d509494067`, which already implements the restore client lifecycle and restore jurisdiction request deadline. This change extracts the timeout helper for reuse and extends the deadline to the backup preflight.

## Safety

- No QA or Production access/writes.
- No R2 API calls or object writes.
- No database schema or migration changes.
- No workflow dispatch or workflow definition changes.
- No merge, deploy, reset or main modification.
- CI must pass on the final branch head before this audit point is closed.
