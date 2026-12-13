# AI Edge Function provider-error sanitization — 2026-11-29

## Scope

This change fixes response disclosure in both AI Edge Functions. PR #698, which introduced strict request-body validation, has since been merged into `main` as `5244a73fb2adf2995c41920720583d45fa4f89e9`. This branch was subsequently rebuilt on that updated `main`; it is no longer stacked on an open parent PR.

## Defect

Both handlers previously returned raw provider or internal exception messages to authenticated clients, including OpenAI upload/analysis messages, Storage errors, unexpected database/transport/JSON exceptions and the literal missing environment-variable name for the OpenAI API key.

Those diagnostics may reveal provider internals, database implementation details, request metadata or configuration names.

## Correction

A shared helper, `supabase/functions/_shared/ai-provider-failure.js`, defines fixed public responses for provider upload failures (HTTP 502), provider analysis failures (HTTP 502), processing failures (HTTP 500) and unavailable AI configuration (HTTP 503).

Both handlers use the same response contract. Provider failures log only HTTP status, provider error code and provider error type. Raw provider messages are not returned. Unexpected exceptions are logged server-side and mapped to a generic public response.

The strict AI request parser and server-side file/workspace/size checks remain in place.

## Regression coverage

`scripts/test-ai-provider-error-sanitization.mjs` verifies stable public responses, safe fallback, absence of private diagnostics, shared-helper usage in both handlers, preservation of request/file validation and exactly-once test registration.

## Exact-head verification

The branch was rebuilt on the updated `main` and tested at exact head `00993d2b7c33a2aae7171baa90807f04eeae5fc2`.

- Build workflow run [49118505804](https://github.com/federico1bartolucci-ctrl/BETHAG/actions/runs/49118505804): SUCCESS, including PostgreSQL bootstrap.
- Baseline Safety workflow run [49118505842](https://github.com/federico1bartolucci-ctrl/BETHAG/actions/runs/49118505842): SUCCESS.
- Authenticated Final QA APP-01..APP-15: NOT CERTIFIED by this change.

## Safety

- No Supabase QA or Production calls/writes.
- No Storage or R2 calls/writes.
- No deployment, reset, migration execution or manual workflow dispatch.