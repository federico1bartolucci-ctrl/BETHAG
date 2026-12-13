# AI provider transport failure handling — 2026-12-13

## Finding

The AI Edge Functions normalized non-2xx provider JSON responses, but rejected network requests and non-JSON responses could escape to the generic internal-processing handler. This incorrectly classified upstream failures as HTTP 500.

Provider requests could also remain pending indefinitely while waiting for response headers or while consuming a stalled JSON body.

## Correction

- Added shared `requestAiProviderJson()` for upload and analysis phases in both AI Edge Functions.
- Normalize transport rejection, invalid JSON, non-2xx JSON and successful JSON responses to a consistent phase-specific result.
- Enforce a 60-second default deadline and a validated maximum of 120 seconds per request, including JSON-body consumption.
- Propagate caller cancellation through an internal AbortController.
- Keep public failures on the existing sanitized HTTP 502 contracts; server diagnostics expose only safe failure kind/status/code/type/error-name metadata.
- Preserve the strict request-body parser, workspace/plan authorization, file validation and size limits already present on current `main`.

## Regression coverage

`scripts/test-ai-provider-transport-failure.mjs` uses injected fake fetch implementations to test transport rejection, invalid JSON, HTTP 429, success, stalled fetch, stalled JSON body, caller cancellation and invalid timeout values. Static guards verify both handlers use the shared helper after the AI enablement and authorization gates.

## Integration status

PR #705 has been merged into `main` as `daba8514cf2bf580e401d525c6d10273a9c4ca27`. This change is being reconstructed on that updated `main`, retaining only the transport/deadline functionality specific to this audit point.

Exact-head CI is pending for the reconstructed branch. Authenticated Final QA APP-01..APP-15 is not certified by this change.

## Safety

- No database schema or migration changes.
- No QA or Production access/writes.
- No Storage or R2 calls/writes.
- No deployment, reset or manual workflow dispatch.