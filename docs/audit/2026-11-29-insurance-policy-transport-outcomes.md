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

## Follow-up finding — update/delete response loss

The #710 correction wrapped the active condominium lookups and policy INSERT, but the active edit and delete branches still awaited `updateInsurancePolicy()` and `deleteInsurancePolicy()` directly. Those helpers throw on a rejected Supabase thenable. The surrounding catch displayed the raw exception as an ordinary failure, even though a lost response does not prove that an UPDATE or DELETE did not commit.

## Follow-up correction

- Add `runInsurancePolicyMutation()` to classify a mutation as completed only when the helper returns a non-empty policy ID.
- Treat rejected transport and malformed/empty mutation results as `unknown`, not as a definite rollback.
- Wrap the active UPDATE and DELETE calls.
- On an uncertain UPDATE, close the stale edit form and reload the authoritative policy list.
- On an uncertain DELETE, reload the authoritative list before the administrator can attempt another action.
- Show operation-specific messages that require checking the refreshed list before retrying.

## Regression

The existing `scripts/test-insurance-policy-mutation-transport-outcomes.mjs` was extended; it remains registered exactly once in `npm test`. It covers rejected update/delete promises, successful returned IDs, malformed mutation results, operation-specific messages, active component wiring, and refresh behavior after uncertain outcomes.

## Safety

Follow-up branch is stacked on PR #710 exact head `6bdb14500a5d80b5c526bb1f52da38d470fb71c1`. No schema changes, no QA/Production access or writes, no main changes, merge, deploy, reset, or manual workflow dispatch.


## Follow-up finding — uncertain INSERT was not reconciled in the active UI

The active inline create handler classified a rejected or malformed INSERT response as `unknown`, and its message told the administrator to reload the policy list before retrying. Unlike the UPDATE and DELETE unknown-outcome branches, however, the create branch left the form open and did not reload authoritative policy state. If the INSERT had committed before the response was lost, the same form could be submitted again and create a duplicate policy.

### Correction

- On an `unknown` create outcome, close/reset the create form before another submission is possible.
- Reload the workspace- and condominium-scoped authoritative policy list.
- Notify the administrator only after the refresh attempt, preserving the warning that the original INSERT outcome was uncertain.
- Keep a definite returned database error distinct: preserve the form for correction and do not perform an unnecessary refresh.

### Runtime regression

Extended `scripts/test-insurance-policy-mutation-transport-outcomes.mjs`, already registered exactly once in `npm test`. It executes the production orchestration helper and asserts the exact order: close form → refresh authoritative list → notify. A definite database rejection is separately verified to preserve the form and skip refresh.

### Safety

Same isolated current-main PR #727. No schema or migration changes, no QA/Production access or writes, no merge, deploy, reset or manual workflow dispatch.
