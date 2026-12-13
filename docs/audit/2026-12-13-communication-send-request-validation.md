# Communication send request validation — 2026-12-13

## Findings

The email Edge Function previously converted `communicationId` with JavaScript `Number()`. That coercion accepts JSON booleans, arrays and numeric-looking forms such as exponent notation or decimal strings, potentially selecting a real communication that the caller did not identify with a valid legacy ID.

The handler also parsed JSON directly and did not explicitly reject malformed JSON, `null`, arrays or primitive roots before subsequent property access.

## Correction

- Add `parseCommunicationLegacyId()` that accepts only positive safe integers or digit-only strings.
- Reject booleans, arrays, objects, null, fractions, exponent notation, signed values, zero and unsafe integers.
- Add `parseCommunicationRequestBody()` to parse request text and require a non-null JSON object.
- Return HTTP 400 before communication lookup, recipient preparation or Resend delivery for invalid bodies/IDs.
- Trim and validate `workspaceId` as a string before database access.

## Regression

Two deterministic tests are registered exactly once in `npm test`:
- `scripts/test-communication-id-validation.mjs`
- `scripts/test-communication-request-body.mjs`

They cover coercion cases, malformed/non-object JSON and validation ordering before database/provider side effects.

## Integration status

The original stacked branches were reconstructed directly on current `main` to avoid carrying 61 unrelated commits. The malformed-body correction from PR #697 is consolidated into this PR; #697 will be closed as superseded after exact-head CI passes.

Exact head: pending CI.

## Safety

No database or migration changes. No QA/Production access or writes, no Resend delivery, no deployment, reset or manual workflow dispatch.