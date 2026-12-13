# 13 December 2026 — Bind targeted Storage cleanup claims to the requested job

## Finding and reproduction

The targeted condominium-delete recovery path passes a specific `cleanupId` to `claim_condominium_storage_cleanup`. The SQL function filters by that ID, but the client parser previously validated only the returned job UUID and workspace-owned paths.

A malformed or corrupted RPC response could return a different pending job from the same workspace. Workspace-path validation alone would pass and the client could delete Storage objects belonging to another condominium cleanup while the original targeted job remained pending.

## Correction

- Pass the requested cleanup ID into `parseCondominiumStorageCleanupClaim`.
- Normalize expected and returned IDs to lowercase.
- Reject any returned job ID that differs from the requested ID.
- Preserve workspace-wide recovery when `cleanupId` is null.
- Reject mismatches before Storage removal or acknowledgement.

No SQL change is required: the database claim function already filters the requested ID. This is a second fail-closed check at the client/RPC boundary.

## Regression

Extended `scripts/test-condominium-storage-delete-outcome.mjs`, already registered in `npm test`. The test requests job A but supplies job B from the same workspace and asserts that the result remains pending, Storage removal is never invoked and acknowledgement is never invoked.

## Integration

This correction is consolidated into PR #762 with the workspace-path scope guard. PR #763 is superseded and will be closed after exact-head CI passes. The consolidated branch is based on current `main` after PR #772.

## Safety

No SQL or canonical migration changes. No QA/Production access or writes. No live Storage, Supabase or R2 calls.