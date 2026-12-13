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


## Additional audit finding — preserve non-2xx HTTP status handling

### Reproduction

The original backup preflight checked `response.ok` before parsing the bucket metadata and Bucket Lock JSON bodies. The first deadline integration moved `response.json()` into the bounded consumer before the caller checked the HTTP status. A 401/403 response with a non-JSON body therefore threw a JSON `SyntaxError` instead of the established, actionable HTTP-status error; a stalled error body could also consume the full request deadline even though the non-2xx status was already available.

### Correction

- Add `consumeSuccessfulControlPlaneJson()` to return the response without reading its body when `response.ok` is false.
- Use that consumer for bucket metadata and Bucket Lock requests, keeping successful JSON parsing inside the shared deadline.
- Preserve the lifecycle endpoint's existing behavior of attempting to read its error JSON for Cloudflare API diagnostics.
- Keep the caller's existing HTTP-status checks and messages unchanged.

### Runtime regression

Extend `scripts/test-storage-backup-control-plane-deadline.mjs` to simulate a 403 response whose `json()` method throws if called. The runtime test verifies that the response/status is returned to the caller, the error body is not consumed, and the backup entry point uses the successful-only consumer for both metadata and Bucket Lock requests. The test remains registered exactly once in `npm test`.


## Additional audit finding — release unread non-2xx response bodies

### Reproduction

The successful-only JSON consumer preserved 401/403 status handling by returning non-2xx responses without parsing their bodies. However, it also left a native Fetch response body unread and uncanceled. Under Node/Undici, an unread response body can retain its connection/resource until the body is consumed, canceled, or reclaimed. Repeated permission failures could therefore retain transport resources even though the preflight had already decided to fail.

### Correction

- Cancel a present non-2xx response body before returning the original response/status.
- Preserve the caller's HTTP-status contract and never parse the error body as JSON.
- If the body cannot be canceled, fail closed with `STORAGE_CONTROL_PLANE_ERROR_BODY_CANCEL_FAILED`, retaining the HTTP status and original cancellation error.
- Keep cancellation inside the same control-plane deadline, so a stalled cleanup cannot outlive the request budget.
- Permit bodyless non-2xx responses without requiring a cancellation method.

### Runtime regression

Extended the existing `scripts/test-storage-backup-control-plane-deadline.mjs`, already registered exactly once in `npm test`, to verify:
- a non-2xx body is canceled exactly once;
- JSON parsing is not attempted;
- bodyless 401 responses preserve their status;
- cancellation failures are surfaced with the original status and cause;
- a stalled cancellation is aborted by the shared deadline.

All cases use injected fake responses; no Cloudflare, R2, Supabase, QA or Production requests are made.


## Consolidation status — 13 December 2026

The backup-side Cloudflare bucket metadata, Bucket Lock and lifecycle requests now use the shared 30-second control-plane deadline in the consolidated PR #742 candidate. The restore-side jurisdiction lookup uses a separate bounded reader in the follow-on PR #744 candidate, so the backup deadline regression does not depend on restore-only files. No live Cloudflare or Supabase requests were made by these changes.
