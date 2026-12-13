# AI Edge Function provider-error sanitization — 2026-11-29

## Scope

This change is stacked on PR #698, which validates the request body before workspace, Storage and OpenAI operations. It addresses a separate response-disclosure defect in the two AI Edge Functions.

## Defect

Both handlers previously returned raw provider or internal exception messages to authenticated clients, including OpenAI upload/analysis messages, Storage errors, unexpected database/transport/JSON exceptions and the literal missing environment-variable name for the OpenAI API key.

Those diagnostics may reveal provider internals, database implementation details, request metadata or configuration names.

## Correction

A shared helper, `supabase/functions/_shared/ai-provider-failure.js`, defines fixed public responses for provider upload failures (HTTP 502), provider analysis failures (HTTP 502), processing failures (HTTP 500) and unavailable AI configuration (HTTP 503).

Both handlers use the same response contract. Provider failures log only HTTP status, provider error code and provider error type. Raw provider messages are not returned. Unexpected exceptions are logged server-side and mapped to a generic public response.

The strict AI request parser from PR #698 and server-side file/workspace/size checks remain in place.

## Regression coverage

`scripts/test-ai-provider-error-sanitization.mjs` verifies stable public responses, safe fallback, absence of private diagnostics, shared-helper usage in both handlers, preservation of request/file validation and exactly-once test registration.

## Verification status

This PR is stacked on PR #698. CI must pass on the final head SHA before this audit point is closed.

## Safety

- No Supabase QA or Production calls/writes.
- No Storage or R2 calls/writes.
- No merge, deployment or reset.