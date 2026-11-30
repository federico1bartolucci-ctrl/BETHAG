# AI incoming request-body deadline and size bound — 2026-11-30

## Audit finding

PR #736 bounded Supabase and OpenAI network fetches with one 110-second processing deadline, but both Edge Functions still consumed the incoming JSON body with `await req.text()`. That convenience reader had no application-level cancellation tied to the same deadline and no byte cap. A client could therefore stall the body stream or send oversized metadata before the function reached the already-bounded Supabase/OpenAI work.

## Reproduction

The runtime regression supplies a request stream that emits an initial JSON fragment and then never closes. The old `req.text()` path would remain pending until the runtime's outer invocation limit. A second regression supplies an oversized declared Content-Length, and a third streams more bytes than the configured cap without relying on Content-Length.

## Correction

- Add `readAiRequestBodyWithDeadline()` to the shared AI request-body module.
- Use the remaining time from the same `createAiProcessingDeadline()` instance already used by Supabase and OpenAI.
- Cancel the incoming request stream when the shared deadline expires or the client aborts.
- Enforce a 256 KiB maximum on actual streamed bytes.
- Use Content-Length only as an early-rejection hint; the streaming byte count remains authoritative.
- Return HTTP 504 with `AI_PROCESSING_DEADLINE_EXCEEDED` on deadline expiry.
- Return HTTP 413 with `AI_REQUEST_BODY_TOO_LARGE` for oversized bodies.
- Preserve the existing JSON-object, workspaceId and files validation and all authorization/plan ordering.

Both `bethag-ai-document` and `bethag-ai-condominium` now use the bounded reader. Neither calls `req.text()` or `req.json()`.

## Runtime regression

Extended the existing `scripts/test-ai-request-body.mjs`, which is already included exactly once in `npm test`. It now covers:

- a valid request body read and parsed normally;
- a stalled incoming body cancelled when the shared processing deadline expires;
- early rejection and cancellation for an oversized Content-Length;
- streamed-byte enforcement when Content-Length is absent;
- client-disconnect cancellation of the incoming body reader;
- both Edge Functions using the shared bounded reader before parsing, membership lookup, plan checks, Storage or OpenAI operations;
- no unbounded `req.text()` or `req.json()` path remains.

All streams are deterministic local test fixtures. No Supabase, OpenAI, QA or Production requests are made.

## Dependency and integration

Draft follow-up stacked on PR #736 exact head `6e8994c29d526af7a15c76b314591348697492cf`. Integrate only after the AI chain #698 → #705 → #706 → #735 → #736 has been reviewed and consolidated in dependency order.

## Safety

- No database schema or migration changes.
- No QA or Production access/writes.
- No external AI API calls.
- No main modification, merge, deploy, reset or manual workflow dispatch.
- Exact-head CI and authenticated Final QA status are tracked in the PR description and must be checked against the current head. The PR remains Draft until the required release gates are satisfied.
