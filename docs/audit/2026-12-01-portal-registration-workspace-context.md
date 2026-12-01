# Portal registration request workspace-context isolation

Date: 2026-12-01

## Reproduced defect

The administrator portal-registration request effect retained a plain array of rows without recording which workspace produced it. When an administrator switched from workspace A to workspace B, the previous A rows remained in React state until B's asynchronous query completed. If the B query failed, the catch block only logged the error and left A's rows visible.

The existing cancellation boolean prevented a late response from overwriting state after cleanup, but it did not clear or context-key the already loaded rows. PR #681 addresses stale RegisterPage loads; it does not cover the separate portal-registration request panel in src/main.tsx.

This can expose stale personal registration details in the wrong workspace context and can leave the wrong request list displayed indefinitely after a failed refresh.

## Correction

- Store portal-registration rows together with the workspace ID that produced them.
- Derive the visible list during render only when the snapshot workspace matches the currently selected workspace and the current session is an administrator with Supabase configured.
- Clear the snapshot synchronously when a new workspace load starts.
- Cancel publication from an older in-flight workspace load during effect cleanup.
- On a failed current-workspace load, retain an empty snapshot and report the error; never retain rows from another workspace.
- Preserve the existing keyset pagination and RLS-backed assigned/unassigned queries.
- Filter an approved request only within the snapshot for the current workspace.

## Runtime regression

Extended scripts/test-portal-registration-request-pagination.mjs, already registered exactly once in npm test.

Coverage includes:
- immediate hiding of workspace A rows when workspace B becomes current;
- no registration rows for non-administrator context;
- publication of rows only after the current workspace load completes;
- a cancelled late response from workspace A cannot overwrite workspace B;
- a failed workspace C load leaves an empty C snapshot;
- existing keyset pagination, concurrent insertion/deletion, page-error and malformed-result regressions.

All load races use deferred local promises. No live Supabase, QA, Production or Storage calls are made.

## Safety

- Isolated draft branch stacked on PR #677 exact head 07e714d448ee97b94950475e50c6fc6399203178.
- No SQL or migration changes.
- No QA/Production access or writes.
- No merge, deploy, reset or manual workflow dispatch.
- Existing PR #151 and #677 heads remain unchanged.
