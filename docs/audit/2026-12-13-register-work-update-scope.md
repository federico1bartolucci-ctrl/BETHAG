# Audit — Register work update scope and zero-row handling

Date: 2026-12-13

## Finding

The Register work editor could update a `condominium_works` row using only its ID and workspace, without retaining the original condominium selection. A selection change could leave the resolved database ID temporarily pointing at the old condominium while the form remained open.

The update also needed to verify that PostgREST returned the exact row. A zero-row UPDATE can return no database error when a row was concurrently deleted or filtered by RLS.

## Correction

- Capture original workspace, condominium database ID and selected legacy condominium when opening an existing work.
- Reject stale workspace/condominium context before any write.
- Validate that the payload still targets the captured workspace and condominium.
- Scope the UPDATE and its reconciliation read by work ID, original workspace and original condominium.
- Preserve the existing stable work/event IDs and `saveWorkWithHistory` reconciliation contract.
- Require the returned row or reconciliation read to match the intended work ID and payload.
- Clear captured scope on successful save, new-work, cancel and workspace/condominium changes.

## Regression

`scripts/test-register-work-update-scope.mjs` covers normal scoped updates, stale selection while the resolved DB ID is old, changed workspace/condominium, cross-scope payload, zero-row and mismatched-row responses, database errors, and current RegisterPage wiring.

## Safety

No schema/migration changes, QA or Production access/writes, deployment, reset or manual workflow dispatch.