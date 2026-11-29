# AI provider transport failure handling — 2026-11-29

## Finding

PR #705 sanitizes HTTP error responses returned by OpenAI, but both AI Edge Functions still call `fetch()` and then `.json()` directly. A rejected fetch (DNS, connection reset or timeout) or a non-JSON provider/gateway response throws into the outer generic processing handler and is reported as HTTP 500. This misclassifies an upstream provider failure as an internal BETHAG processing failure.

The issue affects both file upload and Responses API analysis phases in:

- `supabase/functions/bethag-ai-document/index.ts`
- `supabase/functions/bethag-ai-condominium/index.ts`

## Correction

Add `requestAiProviderJson()` to the shared AI provider helpers. It normalizes:

- transport rejection to a phase-specific provider failure;
- invalid/non-JSON response bodies to a phase-specific provider failure;
- non-2xx JSON responses to a phase-specific provider failure;
- successful JSON responses without changing their payload.

Both Edge Functions use it for upload and analysis. Client responses remain the fixed HTTP 502 contracts from PR #705. Server logs retain only safe failure kind, HTTP status, provider code/type and transport error name; raw provider bodies and exception messages are not returned to clients or added to structured logs.

## Runtime regression

`scripts/test-ai-provider-transport-failure.mjs` exercises upload and analysis phases with mocked fetch implementations for:

- rejected network requests containing sensitive diagnostic text;
- non-JSON provider/gateway responses;
- HTTP 429 provider responses with private messages;
- successful JSON responses.

It also verifies that both handlers use the phase-aware helper, do not parse provider JSON directly, and that the regression is registered exactly once in `npm test`.

## Dependency and safety

- Stacked on PR #705 exact head `46cdca242c2a2099ce7d2c724a432f799d3d78b5`.
- No schema or migration changes.
- No QA or Production access/writes.
- No Storage/R2 calls.
- No merge, deploy, reset or manual workflow dispatch.

## CI diagnosis

The first PR-triggered Build stopped in the existing `test-ai-provider-config.mjs` contract check. That check searched for a direct `fetch("https://api.openai.com/v1/files")` expression and did not recognize the new phase-aware `requestAiProviderJson(fetch, ...)` call, even though the provider URL remains after the AI enablement gate. The assertion now checks the provider endpoint URL itself, preserving the gate-order requirement without requiring a specific transport implementation. No application behavior was changed by this test-only correction.


## CI diagnosis — superseded SHA

Build [#46247772976](https://github.com/federico1bartolucci-ctrl/BETHAG/actions/runs/46247772976) on SHA `1ea7d5096883a8eec20cc702fad06e85f97b367e` passed the AI cost-gate assertion but failed Deno type-check in `bethag-ai-condominium/index.ts`: the JavaScript helper's caught `error` value is inferred as `{}`, so TypeScript rejected direct `.name` access. The shared helper now exposes a sanitized `errorName` field, and both Edge Functions log that field without inspecting the unknown error object. Runtime tests assert TypeError/SyntaxError classification. No provider behavior or public response contract changed.


Build [#46248513671](https://github.com/federico1bartolucci-ctrl/BETHAG/actions/runs/46248513671) on SHA `a7f23301b9bf62b9d73b7249f98a9ebe9542317d` passed the provider-gate, Deno type-check, and the existing AI plan/size regressions, then failed the older `test-ai-request-body.mjs` source-order assertion because it still searched for a direct `fetch()` URL. The assertion now locates the actual `requestAiProviderJson(fetch, .../files)` invocation, preserving the required ordering check without treating a helper declaration as a network call.
