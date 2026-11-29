# Validate insurance policy data in the active component

Date: 2026-11-28

## Finding

The validation helper introduced by the insurance-policy validation work was used by the standalone `src/InsurancePoliciesSection.tsx` component. The application entry point, however, defines a later local `InsurancePoliciesSection` in `src/main.tsx`; that local declaration shadows the imported component and is the active implementation rendered by the application.

Its `savePolicy()` handler checked only company and policy number before resolving the condominium and issuing insert/update operations. It did not call `validateInsurancePolicyForm()`. Consequently, reversed or impossible dates and negative/non-finite amounts were not rejected by the active component before persistence. Database CHECK constraints might reject some values, but that is not equivalent to client-side pre-persistence validation and gives a different error path.

## Correction

- Import the existing `validateInsurancePolicyForm()` helper into `src/main.tsx`.
- Invoke it in the active inline `savePolicy()` before workspace/condominium lookup and before any insert/update.
- Surface the helper's actionable validation message and stop without changing the form.
- Preserve the existing validation helper and standalone-component validation; no duplicated validation rules.

## Runtime regression

Added `scripts/test-active-insurance-policy-date-validation.mjs`, registered exactly once in `npm test`.

It checks valid values, reversed dates, impossible dates, negative premium, non-finite deductible, optional empty values, and—critically—that the active inline component imports and calls the helper before persistence operations.

## Follow-up finding — active component workspace context

The parent already passed `workspaceId` to the active inline component, but the inline function signature ignored that prop and called `getActiveWorkspaceId()` again during load, save and delete. Its policy/error state and request-generation guard were keyed only by the legacy condominium ID.

Because legacy condominium IDs are unique only inside a workspace, switching from workspace A to workspace B while both contain legacy ID 42 could leave workspace A's previously loaded policies visible under workspace B until the next effect completed. A save started from the old form could also resolve the same legacy ID in the newly active workspace and insert the old form data there.

## Follow-up correction

- Accept and use the captured `workspaceId` prop in the active inline component; do not re-resolve the active workspace during asynchronous operations.
- Key visible policies, load errors and edit-form state by both workspace ID and legacy condominium ID.
- Invalidate in-flight reads and recheck the captured context before and after save/delete operations.
- Keep both condominium and policy reads explicitly workspace-scoped.
- Preserve the existing date/amount validator and standalone component; no duplicated validation rules.

The active runtime regression executes the workspace-context helper against two workspaces sharing the same legacy condominium ID, and verifies stale workspace/condominium contexts are rejected. Source-wiring assertions ensure the rendered inline component consumes the workspace prop and no longer calls `getActiveWorkspaceId()`.

## Safety

- Stacked on PR #683, whose base is PR #682.
- No schema or migration changes.
- No QA or Production database/Storage access or writes.
- No merge, deploy, reset or manual workflow dispatch.
