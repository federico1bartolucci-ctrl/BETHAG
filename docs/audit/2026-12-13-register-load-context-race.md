# Register workspace/condominium stale-load isolation

Date: 2026-12-13

## Finding

RegisterPage loaded items, suppliers, works, documents, funds and SAL rows after resolving the selected condominium. Requests from an earlier workspace/condominium context could complete after a context switch and overwrite the newer screen state. The condominium resolver could also replace the current database ID with a stale result.

## Correction

- Assign a monotonically increasing request ID to every Register load.
- Guard condominium resolution, list results, errors and loading state with the current request generation.
- Invalidate outstanding requests on effect cleanup/unmount.
- Associate loaded data with the exact `[workspaceId, selected]` context and hide the previous context while the new one is loading or has failed.
- Close modals and clear document, payment, history and edit selections when the workspace/condominium context changes.
- Preserve the current-main Register supplier, document-link compare-and-swap, work-save and SAL flows.

## Regression

`scripts/test-register-load-context-race.mjs` covers request generations, a late response from a previous workspace, stale resolver/list/error/loading guards, effect cleanup, context-key UI isolation, modal cleanup and exactly-once test registration.

## Integration status

This branch was reconstructed directly on current `main` after the previously merged invoice-event work. Exact-head CI is pending. No schema or migration changes are required.

## Safety

- No QA or Production database/Storage access or writes.
- No schema or migration changes.
- No deployment, reset or manual workflow dispatch.