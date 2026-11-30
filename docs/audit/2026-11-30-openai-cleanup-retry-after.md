# OpenAI temporary-file cleanup: bounded Retry-After handling

## Audit finding

The shared OpenAI temporary-file cleanup retried HTTP 429 and 5xx responses immediately. It did not inspect the response `Retry-After` header. When OpenAI rate-limited a DELETE request, the immediate second attempt could arrive before the advertised retry window and be rejected again, leaving the temporary file until its provider-side expiry.

This is separate from PR #659, which honors Retry-After for Supabase Storage cleanup. The OpenAI file DELETE endpoint uses `deleteTemporaryOpenAIFile()` and had no equivalent handling.

## Reproduction

A deterministic fetch fixture returned:

1. HTTP 429 with `Retry-After: 1`.
2. HTTP 204 on the next call.

Before the correction, the second DELETE was issued immediately instead of waiting for the advertised one-second interval.

A second fixture returned HTTP 429 with `Retry-After: 60`. The previous implementation retried immediately, violating the provider's requested delay.

## Correction

- Parse both Retry-After delta-seconds and HTTP-date forms.
- Honor delays up to 5 seconds before the single permitted retry.
- For a missing or invalid Retry-After on HTTP 429, use a small bounded 250 ms fallback delay.
- If the provider requests more than the 5-second cleanup retry budget, do not retry early. Return a stable `OPENAI_TEMP_FILE_DELETE_RETRY_AFTER_EXCEEDS_BUDGET` result with the HTTP status and parsed delay.
- Preserve the existing per-attempt timeout, two-attempt maximum, 404 idempotent success, permanent 4xx behavior, response-body cancellation, and sanitized diagnostics.

The maximum added wait is 5 seconds; the retry count and per-attempt deadline remain unchanged.

## Runtime regression

Extended `scripts/test-openai-temporary-file-cleanup.mjs`, already registered exactly once in `npm test`.

Coverage:
- HTTP 429 with delta-seconds waits before retry and recovers on HTTP 204.
- HTTP 429 with an invalid/missing Retry-After uses the bounded 250 ms fallback.
- HTTP 429 with a delay beyond the budget is not retried early.
- HTTP 503 with HTTP-date Retry-After is parsed and not retried before the requested interval.
- Existing success, 404, 408, 503, transport, timeout, response-body cancellation and invalid-timeout scenarios remain covered.

All tests use injected local fetch fixtures. No OpenAI API request is made.

## Dependency and safety

- Draft follow-up stacked on PR #739 exact head `b538005488012fa7c97cc040db944eaaee9e5ac6`.
- No schema or migration changes.
- No QA/Production access or writes.
- No live OpenAI, Supabase or R2 calls.
- No main modification, merge, deploy, reset or manual workflow dispatch.
- PR #735 and its descendants remain unchanged; this follow-up does not rewrite a certified parent head.
