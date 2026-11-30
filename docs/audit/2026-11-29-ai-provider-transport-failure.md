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

## Additional audit finding — unbounded provider requests

### Reproduction

The phase-aware helper normalized rejected fetches and invalid JSON, but did not impose a deadline. A provider request that never returned headers, or returned headers and then stalled while the JSON body was being consumed, could keep either AI Edge Function waiting until the platform terminated the invocation. The same issue affected both file-upload and Responses API calls.

### Correction

- Add a 60-second default deadline and a validated maximum of 120 seconds per provider request.
- Use an internal `AbortController` to abort stalled provider requests.
- Keep the same deadline active through complete `response.json()` consumption.
- Preserve an optional caller-provided `AbortSignal` by forwarding its cancellation to the internal controller rather than overwriting it.
- Return a phase-specific sanitized failure with `kind: "timeout"` or `kind: "aborted"`; never expose provider credentials or raw transport messages in the public response.
- Preserve the existing transport, invalid-JSON, HTTP and success result contracts.

The deadline is per provider request, not a total invocation budget. The separate best-effort DELETE calls used to remove uploaded OpenAI files remain a follow-up item and are not represented as bounded by this change.

### Runtime regression

Extended the existing `scripts/test-ai-provider-transport-failure.mjs`, which remains registered exactly once in `npm test`. New deterministic cases verify:

- a fetch that never returns headers is aborted at the configured deadline;
- a response whose JSON body stalls after headers is aborted by the same deadline;
- caller cancellation is forwarded to the provider fetch;
- invalid and unbounded timeout values are rejected before network access;
- phase-specific sanitized public errors remain unchanged.

All new tests use injected fake fetch implementations; they do not call OpenAI, Supabase, QA or Production.
