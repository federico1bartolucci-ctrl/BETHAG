# Delete-account internal error disclosure — 2026-12-13

## Finding

The delete-account Edge Function returned raw Supabase/PostgREST/Auth error messages to the authenticated caller in several failure paths:
- reading `user_security_settings`;
- verifying the personal security code;
- the last-active-workspace-admin precheck;
- Auth user deletion through `createDeleteAccountFailureResponse`.

These messages can disclose internal table, schema, RPC, constraint or provider details. A confirmed last-active-workspace-admin conflict must remain an actionable HTTP 409, but unrelated infrastructure failures should not expose backend details.

## Correction

- Add a stable generic HTTP 500 response helper.
- Preserve the existing last-active-workspace-admin marker mapping to HTTP 409.
- Log internal failures server-side at each failure boundary.
- Return the generic message for settings lookup, security-code RPC, last-admin precheck and Auth deletion failures.
- Do not log or return the submitted personal security code.
- Preserve the malformed/non-object request-body guard, which returns HTTP 400 before security/database/deletion operations.

## Regression

Extended `scripts/test-delete-account-last-admin-response.mjs` and `scripts/test-delete-account-security-code-rpc-errors.mjs`, both already registered in `npm test`. The request-body regression remains registered once.

Coverage includes stable HTTP 409 for confirmed last-admin conflicts, generic HTTP 500 without provider/database details, server-side logging, invalid security-code HTTP 403, and validation ordering before sensitive operations.

## Integration status

The error-disclosure correction from PR #704 is consolidated into PR #703. The old stacked branch is not integrated separately. Exact-head Build and Baseline Safety are pending after this consolidation.

## Safety

- No database or migration changes.
- No QA or Production access or writes.
- No Auth deletion or security-code RPC calls.
- No deployment, reset or manual workflow dispatch.