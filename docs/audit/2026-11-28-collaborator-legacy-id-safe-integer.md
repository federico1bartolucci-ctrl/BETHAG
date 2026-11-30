# Collaborator invitation — validate positive safe legacy IDs

Date: 2026-11-28

## Finding

The active `bethag-invite-collaborator` Edge Function converted `body.legacyId` with `Number(body.legacyId || 0)` and only checked truthiness. Fractional values therefore passed request validation and failed later at the bigint membership write, after Auth invitation/profile side effects. Numeric strings above JavaScript's safe-integer range could also be rounded before membership lookup/upsert, potentially targeting a different legacy identity.

## Correction

- Parse only positive safe integers.
- Preserve compatibility with positive decimal integer strings, including surrounding whitespace and leading zeroes.
- Reject fractional, scientific-notation, blank, zero, negative, non-finite, boolean, object/array, and unsafe integer values.
- Validate before membership lookup, Auth invitation, profile writes, or workspace membership upsert.
- Keep the canonical workspace-scoped unique index as the final concurrency guard.

## Runtime regression

`scripts/test-collaborator-legacy-id-validation.mjs` exercises the production parser and verifies that the active Edge Function invokes it before membership/Auth/profile side effects. It is registered once in the full `npm test` command.

## Safety

No schema or migration changes. No QA/Production access or writes. No merge, deploy, reset, or manual workflow dispatch.
