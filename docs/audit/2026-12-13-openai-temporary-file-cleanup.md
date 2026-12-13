# Bounded OpenAI temporary-file cleanup — 2026-12-13

## Audit finding

The AI provider upload and analysis requests now have per-request deadlines, but temporary OpenAI file DELETE operations in both Edge Functions were still unbounded. A stalled cleanup could keep the function pending after the analysis result had already been determined.

## Correction

- Add shared `deleteTemporaryOpenAIFile()` for both AI Edge Functions.
- Apply a 10-second default deadline per DELETE attempt, with a validated maximum of 30 seconds.
- Abort stalled requests through AbortController.
- Retry once for transport errors, timeouts, HTTP 408, HTTP 429 and 5xx responses.
- Treat HTTP 404 as idempotent success; do not retry permanent 4xx responses other than 408/429.
- Start cancellation of unused response bodies without awaiting an unbounded cancellation promise.
- Return only stable error codes and sanitized error names; do not expose raw transport messages, API keys or file IDs in cleanup diagnostics.
- Keep cleanup in each handler's `finally` block and preserve best-effort behavior.

## Regression coverage

`scripts/test-openai-temporary-file-cleanup.mjs` uses injected fake fetch implementations to test 204 success, 404 idempotency, 408 and 503 retries, permanent 401, retry exhaustion, network recovery, stalled-request abort, non-blocking body cancellation and invalid timeout rejection. It also checks both handler integrations and exactly-once test registration. The existing AI request-body ordering guard now recognizes the shared provider-helper invocation instead of the removed direct-fetch expression.

## Integration status

PR #706 is merged into `main` as `9eaadebb338c8cdfe8cb9abb59e209d7a538fff1`. This follow-up is reconstructed directly on that current main commit and contains only temporary-file cleanup hardening, its runtime regression and audit documentation.

Exact-head CI is pending. Authenticated Final QA APP-01..APP-15 is not certified by this change.

## Safety

- No database schema or migration changes.
- No QA or Production access/writes.
- No OpenAI API requests.
- No deployment, reset or manual workflow dispatch.