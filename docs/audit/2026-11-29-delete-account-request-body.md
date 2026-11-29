# Delete-account request body validation

Date: 29 November 2026

## Finding

The delete-account Edge Function caught JSON syntax errors, but it assumed every syntactically valid JSON value was an object. A request body containing the valid JSON value `null` therefore caused an uncaught property-access TypeError at `body.confirmation`, producing a server error instead of a client validation response.

Arrays and other primitive roots were also not explicitly rejected as malformed request shapes.

## Reproduction

- `null` parses successfully, then property access throws.
- `[]`, strings, numbers and booleans parse successfully but are not valid delete-account request objects.
- Invalid or empty JSON already returned HTTP 400.

## Correction

- Extract request parsing into `parseDeleteAccountRequestBody`.
- Catch JSON parse failures.
- Reject null, arrays and primitive JSON roots.
- Keep the exact confirmation and optional security-code validation in the handler.
- Return HTTP 400 before reading security settings, verifying a personal code, checking workspace administrator status, or deleting the Auth user.

## Regression

`scripts/test-delete-account-request-body.mjs` exercises malformed JSON, null, arrays and primitive roots, plus a valid request object. It also verifies that the production handler uses the parser before all security/database/deletion operations and that the regression is registered exactly once in `npm test`.

## Safety

- Isolated branch: `audit/delete-account-malformed-json-body-20261129`.
- No database or migration changes.
- No QA or Production access or writes.
- No merge, deploy, reset, or manual workflow dispatch.
