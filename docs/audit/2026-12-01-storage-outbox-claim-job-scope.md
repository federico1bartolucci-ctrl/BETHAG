# 1 December 2026 — Bind targeted Storage cleanup claims to the requested job

## Finding and reproduction

The client requested a specific cleanup job after a condominium deletion by passing `cleanupId` to `claim_condominium_storage_cleanup`. The SQL function correctly filters by that ID, but the client parser validated only that the returned `jobId` was a UUID and that its paths belonged to the active workspace.

A malformed or corrupted RPC response could therefore return a different pending job from the same workspace. The workspace-path check would pass, and the client could delete Storage objects belonging to another condominium cleanup while the original targeted job remained pending.

## Correction

- Pass the requested cleanup ID into `parseCondominiumStorageCleanupClaim`.
- Normalize the expected ID and the returned job ID to lowercase.
- When a targeted cleanup ID is present, reject any claimed job whose ID differs.
- Preserve workspace-wide recovery behavior when `cleanupId` is null; in that mode the database may return any eligible job in the workspace.
- Reject the mismatched claim before Storage removal or acknowledgement.

The SQL claim function already applies the requested ID filter. This is a second fail-closed check at the client/RPC boundary; no SQL change is required.

## Runtime regression

Extended `scripts/test-condominium-storage-delete-outcome.mjs`, already registered in `npm test`.

The regression requests job A but supplies a valid-looking claim for job B in the same workspace. It asserts:

- the result remains pending with `outbox_claim_failed`;
- the Storage removal callback is never invoked;
- the acknowledgement callback is never invoked.

Existing successful targeted-claim cases continue to verify that matching job IDs are accepted.

## Scope and safety

- Draft stacked on PR #762 exact head `6eefe3d0b0c73c08cb1d1f7955c9d2dcf5848b90`.
- Only the client claim parser, its already-registered runtime test, and this audit note are changed.
- No SQL or canonical migration changes.
- No QA/Production access or writes.
- No R2, live Storage, Supabase data, or secrets are accessed or modified.
- No merge, deploy, reset, or manual workflow dispatch.
- Exact-head Build and PostgreSQL CI are required before certification.
