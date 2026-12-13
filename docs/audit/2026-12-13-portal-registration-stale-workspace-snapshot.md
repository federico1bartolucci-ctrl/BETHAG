# Portal registration: prevent stale rows across workspace switches

**Date:** 1 December 2026  
**Scope:** administrator portal-registration request panel in `src/main.tsx`.

## Finding

The request panel stored a plain array. When an administrator switched from workspace A to B, A's rows remained in React state until B's asynchronous query completed. If B's load failed, A's personal registration details could remain visible indefinitely.

A cancellation flag prevented late responses from publishing after cleanup, but did not associate already-loaded rows with their originating workspace or hide them synchronously during a workspace switch.

## Correction

- Store rows together with the workspace ID that produced them.
- Derive visible rows during render only when the snapshot workspace matches the selected workspace and the current session is an administrator with Supabase configured.
- Clear the snapshot synchronously when a new workspace load starts.
- Cancel publication from an older in-flight workspace load during effect cleanup.
- On a failed current-workspace load, keep the current snapshot empty and report the error.
- Remove an approved request only from the snapshot belonging to the currently selected workspace.

## Regression coverage

The portal-registration pagination regression now uses deferred local promises to verify:
- switching A to B immediately hides A's rows before B finishes loading;
- non-administrator contexts never receive registration-request rows;
- only the completed current-workspace result becomes visible;
- a cancelled late A response cannot overwrite B;
- a failed C load leaves C empty instead of retaining another workspace's rows.

The same suite also covers keyset pagination, selected-workspace scoping of RLS-visible unassigned requests, same-name ambiguity, fail-closed condominium lookup, and cross-query reassignment deduplication.

## Safety

- No SQL or migration changes.
- No live Supabase, QA, Production or Storage calls.
- No secrets or repository settings changed.
- No deployment, reset or manual workflow dispatch.