# Insurance policy mutation transport outcomes

## Finding

The active inline `InsurancePoliciesSection` in `src/main.tsx` is distinct from the imported standalone component. Its save handler awaited the condominium lookup and policy INSERT directly. A rejected Supabase transport promise bypassed the returned-`error` checks and escaped the click handler, which invokes `void savePolicy()`. The administrator received no actionable outcome.

For a policy INSERT, a rejected transport promise does not prove that the server did not commit the request. Treating it as an ordinary failed insert and inviting an immediate retry can create a duplicate policy.

The delete handler had the same uncaught-rejection gap in its preliminary condominium lookup. The standalone #176 feedback regression checks returned database errors, not a rejected thenable in this active inline path.

## Correction

- Normalize Supabase request outcomes as `completed`, `failed`, or `unknown`.
- Catch rejected thenables and malformed response shapes.
- Wrap the active save and delete condominium lookups.
- Wrap the policy INSERT.
- Preserve returned database error messages for actionable feedback.
- For an uncertain INSERT, tell the administrator to reload the policy list before retrying; do not claim success or definite failure.
- Keep the existing update/delete mutation helpers and workspace/condominium scope unchanged.

## Regression

`scripts/test-insurance-policy-mutation-transport-outcomes.mjs` exercises rejected transport, returned database error, successful insert with null data, successful lookup and malformed result. It also verifies active-handler wiring and exactly one `npm test` registration.

## Safety

- Branch based on PR #685 exact head `5f6161e30caefde1ce27a170af5dcb8e5ae409bf`.
- No schema or migration changes.
- No QA or Production access/writes.
- No main changes, merge, deploy, reset or manual workflow dispatch.
