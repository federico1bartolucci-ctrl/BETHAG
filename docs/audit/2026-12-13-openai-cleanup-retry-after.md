# OpenAI temporary-file cleanup: bounded Retry-After handling

## Audit finding

The shared OpenAI temporary-file cleanup retried HTTP 429 and 5xx responses immediately and ignored the provider's `Retry-After` header. On HTTP 429 this could send the second DELETE before the advertised rate-limit window, receive another 429, and leave the temporary file until provider-side expiry.

This is specific to the OpenAI file DELETE path, which uses `deleteTemporaryOpenAIFile()`.

## Reproduction

A deterministic fetch fixture returns HTTP 429 with `Retry-After: 1`, followed by HTTP 204. The previous helper issued the second DELETE immediately rather than waiting one second.

A second fixture returns HTTP 429 with `Retry-After: 60`; the previous helper retried early instead of respecting the advertised delay.

## Correction

- Parse both Retry-After delta-seconds and HTTP-date values.
- Honor delays up to 5 seconds before the single permitted retry.
- For a missing or invalid Retry-After on HTTP 429, use a bounded 250 ms fallback delay.
- If the provider requests more than the 5-second cleanup retry budget, do not retry early. Return a stable `OPENAI_TEMP_FILE_DELETE_RETRY_AFTER_EXCEEDS_BUDGET` result with the HTTP status and parsed delay.
- Preserve the existing per-attempt timeout, two-attempt maximum, 404 idempotent success, permanent 4xx behavior, response-body cancellation, and sanitized diagnostics.

## Runtime regression

Extended `scripts/test-openai-temporary-file-cleanup.mjs`, already registered exactly once in `npm test`.

Coverage includes 429 delta-seconds delay and recovery, invalid-header fallback, over-budget delays without early retry, HTTP-date parsing, plus the existing success, 404, 408, 503, transport, timeout, response-body cancellation and invalid-timeout scenarios. All tests use local fetch fixtures; no OpenAI API request is made.

## Integration status

The prior AI chain is already integrated in `main`, including PR #739 (merge commit `3b6b876fe0a056eca7dd53a98d5b9968671af2f0`). This change has been reconstructed directly on that current main commit and contains only the Retry-After parser, bounded retry behavior, regression coverage and this audit record.

Exact reconstructed head: pending CI.

Authenticated Final QA APP-01..APP-15 is not certified by this change.

## Safety

- No database schema or migration changes.
- No QA or Production access/writes.
- No live OpenAI, Supabase or R2 calls.
- No deployment, reset or manual workflow dispatch.