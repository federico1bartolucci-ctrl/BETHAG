# Bounded incoming AI request-body consumption — 2026-12-13

## Audit finding

The shared 110-second AI processing deadline covered Supabase Auth/DB/Storage and OpenAI provider requests, but the incoming HTTP body was still read through `req.text()`. That reader was not cancelled by the shared deadline and had no application-level byte cap.

## Correction

- Add `readAiRequestBodyWithDeadline()` to the shared AI request-body module.
- Use the remaining time from the same `createAiProcessingDeadline()` instance used by Supabase and OpenAI.
- Cancel incoming stream consumption when the shared deadline expires or the client aborts.
- Enforce a 256 KiB maximum against actual streamed bytes.
- Treat `Content-Length` only as an early-rejection hint; the streamed byte count remains authoritative.
- Return HTTP 504 with `AI_PROCESSING_DEADLINE_EXCEEDED` on deadline expiry.
- Return HTTP 413 with `AI_REQUEST_BODY_TOO_LARGE` for oversized bodies.
- Preserve strict JSON-object, workspaceId and files validation and the existing authorization/plan ordering.
- Remove unbounded `req.text()` and `req.json()` body-reader paths from both AI Edge Functions.

## Regression coverage

The expanded `scripts/test-ai-request-body.mjs` covers valid input, stalled stream cancellation, early Content-Length rejection, actual streamed-byte enforcement without Content-Length, client abort, both Edge Function integrations and absence of unbounded convenience readers. The provider-error sanitization regression also verifies the bounded reader and strict parser remain in use.

All streams are deterministic local fixtures. No Supabase, OpenAI, QA or Production requests are made.

## Integration status

PR #736 has been merged into `main` as `f85ac09d786df7276a8db2f2666e82a6a01bc562`. This follow-up is reconstructed directly on that current main commit.

The branch now targets current `main` directly. Exact-head CI is pending on this updated base. Authenticated Final QA APP-01..APP-15 is not certified by this change.

## Safety

- No database schema or migration changes.
- No QA or Production access/writes.
- No external AI API calls.
- No deployment, reset or manual workflow dispatch.