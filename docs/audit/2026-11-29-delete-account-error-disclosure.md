# Delete-account internal error disclosure

Date: 29 November 2026

## Finding

The delete-account Edge Function returned raw Supabase/PostgREST/Auth error messages to the authenticated caller in three failure paths:

- reading `user_security_settings`;
- the last-active-workspace-admin precheck;
- Auth user deletion through `createDeleteAccountFailureResponse`.

These messages can disclose internal table, schema, RPC, constraint or provider details. The personal-security-code verification path already returned a generic client message; this change standardizes it on the same helper while retaining server-side diagnostics.

## Reproduction

A mocked PostgREST error such as:

`relation "public.user_security_settings" does not exist; schema cache lookup failed`

was returned unchanged in the HTTP 500 response body. The last-admin precheck and Auth failure response paths likewise returned raw messages.

## Correction

- Add a stable generic HTTP 500 response helper.
- Preserve the last-active-workspace-admin marker mapping to HTTP 409.
- Log internal errors server-side at each failure boundary.
- Return the generic message for settings lookup, security-code RPC, last-admin precheck and Auth deletion failures.
- Do not log or return the submitted personal security code.

## Runtime regression

Extended `scripts/test-delete-account-last-admin-response.mjs`, which is already registered exactly once in `npm test`.

The regression covers:
- confirmed last-admin conflict remains HTTP 409;
- stable database guard marker remains HTTP 409;
- unrelated Auth failures return the generic message;
- database schema/provider details are absent from the response;
- settings, security-code, last-admin and Auth failure paths log server-side and use the generic response helper;
- existing last-admin recheck remains in place;
- the regression remains registered exactly once.

## Safety

- Isolated branch: `audit/delete-account-internal-error-disclosure-20261129`.
- No database or migration changes.
- No QA or Production access or writes.
- No merge, deploy, reset or manual workflow dispatch.
