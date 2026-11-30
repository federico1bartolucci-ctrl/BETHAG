# Bounded OpenAI temporary-file cleanup — 2026-11-30

## Audit finding

The AI provider deadline added in PR #706 covers file upload and Responses API analysis, but the temporary OpenAI file DELETE operations in both Edge Functions still used unbounded fetch calls from their `finally` blocks. A stalled DELETE could therefore hold the Edge Function after the analysis result or error had already been determined.

The older PR #199 introduced retry and HTTP-status handling, but its branch is based on main at `29ae2870618069e59c21c0c1ae5c642be2f1ca1b` and is 146 commits behind current main. It is not safe to integrate independently. This follow-up carries forward its idempotent 404, retry and permanent-4xx behavior while adding a bounded deadline on the current AI provider chain.

## Additional finding — HTTP 408 classification

HTTP 408 (Request Timeout) was treated as a permanent 4xx response, so the helper returned after the first attempt instead of using its bounded retry. A deterministic 408-then-204 response reproduced the missed recovery path.

## Reproduction

The runtime regression injects a DELETE fetch implementation that never resolves until its AbortSignal fires. Before this correction, the cleanup promise remained pending indefinitely. A second deterministic case returns HTTP 204 while exposing a response-body cancellation promise that never settles; the cleanup helper must not await that unused body cancellation.

## Correction

- Add shared `deleteTemporaryOpenAIFile()` for both AI Edge Functions.
- Apply a 10-second default deadline to each DELETE attempt; validated maximum is 30 seconds.
- Abort stalled requests through an internal AbortController.
- Preserve one retry for network errors, timeouts, HTTP 429 and 5xx responses.
- Treat HTTP 404 as idempotent success; do not retry permanent 4xx responses other than 429.
- Start cancellation of unused response bodies without awaiting an unbounded body-cancellation promise.
- Return only stable error codes and sanitized error names; never return raw transport messages, API keys or file IDs in cleanup diagnostics.
- Keep cleanup in each handler's `finally` block and preserve the existing best-effort behavior.

With the existing maximum of 20 uploaded files and parallel cleanup, the default per-file policy bounds a stalled cleanup wave to two 10-second attempts, subject to the runtime honoring AbortSignal. The helper's maximum configurable per-attempt timeout is 30 seconds.

## Runtime regression

Added `scripts/test-openai-temporary-file-cleanup.mjs` and registered it exactly once in `npm test`. It covers:

- HTTP 204 success and response-body cancellation;
- HTTP 404 idempotent success;
- transient 408 Request Timeout retry and success, plus retry exhaustion;
- transient 503 retry and success;
- permanent 401 without retry;
- retry exhaustion;
- network recovery;
- stalled DELETE abort and bounded retry;
- non-blocking cancellation of unused response bodies;
- rejection of invalid/unbounded timeout values before fetch;
- both Edge Function handlers using the shared helper and emitting only safe diagnostics.

All tests use injected fake fetch implementations. No OpenAI, Supabase, QA or Production requests are made.

## Dependency and integration

Draft follow-up stacked on PR #706 exact head `ae03aeae1061e2a18399bdb0ff7d1689c62a3b29`, which is itself stacked on #705 → #698. Do not integrate this PR independently of that AI chain.

This PR carries forward the relevant cleanup behavior from stale PR #199; after exact-head CI passes, #199 is superseded and should remain closed to prevent duplicate integration work.

## Safety

- Isolated branch from the exact PR #706 head.
- No database schema or migration changes.
- No QA or Production access/writes.
- No OpenAI API requests.
- No main modification.
- No merge, deploy, reset or manual workflow dispatch.
