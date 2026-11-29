# AI Edge Function provider-error sanitization — 2026-11-29

## Scope

This change is stacked on PR #698, which validates the request body before workspace, Storage and OpenAI operations. It addresses a separate response-disclosure defect in:

- `supabase/functions/bethag-ai-document/index.ts`
- `supabase/functions/bethag-ai-condominium/index.ts`

## Defect

Both handlers previously returned raw provider or internal exception messages to authenticated clients. Examples included:

- OpenAI file-upload `error.message`;
- OpenAI Responses API `error.message`;
- Supabase Storage/download errors wrapped in thrown exceptions;
- unexpected database, transport and JSON parsing exceptions;
- the literal missing environment-variable name for the OpenAI API key.

Those diagnostics are useful to operators but are not a stable or appropriately scoped client contract. They may reveal provider internals, database implementation details, request metadata or configuration names.

## Correction

A shared helper, `supabase/functions/_shared/ai-provider-failure.js`, now defines fixed public responses for:

- provider file upload failures (HTTP 502);
- provider analysis failures (HTTP 502);
- unhandled processing failures (HTTP 500);
- unavailable AI provider configuration (HTTP 503).

Both handlers use the same response contract. Provider failures log only HTTP status, provider error code and provider error type; the raw provider message is not included in the response. Unhandled exceptions are logged server-side and mapped to a generic public response.

The existing strict AI request parser from PR #698 and the server-side file/workspace/size checks remain in place.

## Regression coverage

`scripts/test-ai-provider-error-sanitization.mjs` verifies:

- stable public status, code and Italian message for each failure phase;
- safe fallback for an unknown phase;
- no provider credentials, internal database details, request IDs or internal URLs in public payloads;
- both handlers use the shared helper for upload, analysis, processing and unavailable states;
- neither handler serializes raw OpenAI provider messages or caught exception messages;
- the strict request-body and file-validation gates from PR #698 remain present;
- the regression is registered exactly once in `npm test`.

## Verification status

This PR is a Draft stacked on PR #698. It does not change database schema, migrations, QA or Production. CI must pass on the final head SHA before this audit point is closed.

## Safety

- No Supabase QA or Production calls/writes.
- No Storage or R2 calls/writes.
- No merge, deployment or reset.
