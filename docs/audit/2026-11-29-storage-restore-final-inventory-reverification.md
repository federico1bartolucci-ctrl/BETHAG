# R2 restore: re-verify target objects at completion

Date: 2026-11-29

## Finding

The resumable restore preflight verifies every existing target object's SHA-256, size and manifest-preserved metadata. New objects are also read back and checked immediately after PUT. However, the final completion gate previously listed the target and compared only its key set with the manifest.

An object could therefore pass preflight (or its immediate PUT check), then be changed before final completion. Because its key remained present, the key-only gate could still return success and the restore entry point could print `RESTORE_VERIFIED`.

## Reproduction

The runtime regression uses an isolated fake S3 target:

1. An existing object has the expected bytes, size, SHA-256 and metadata, so resume preflight accepts it.
2. Before the remaining manifest objects are written, the existing object's bytes are changed while its key is retained.
3. The missing objects are restored successfully.
4. A key-only final inventory still exactly matches the manifest and previously accepted the altered object.

A second case changes only `Content-Type` after preflight while preserving the key and bytes.

## Correction

- Require `GetObjectCommand` and the body reader in `assertRestoreTargetComplete`.
- After exact key-set validation, re-read every target object.
- Recompute SHA-256 and byte length against the manifest.
- Reuse the existing metadata comparator for all preserved HTTP headers, Expires and user metadata.
- Pass the object reader from the restore entry point into the final completion gate.
- Do not overwrite or delete an object that fails final verification.

## Runtime regression

Extended `scripts/test-storage-restore-resume.mjs`, already registered exactly once in `npm test`.

Coverage:
- Reproduces a same-key byte mutation after preflight; confirms the old key-only inventory still sees the exact manifest key set, then verifies final completion rejects the changed bytes.
- Reproduces a metadata-only mutation after preflight and verifies final completion rejects the mismatch.
- Preserves existing interrupted-resume, pagination, unexpected-key, folder-marker, SHA-256/size and read-after-write metadata checks.

## Limits

The final verification is a last integrity check, not an atomic lock on the target bucket. A separate actor with write access could still change an object after that object's final read. The recovery target must therefore remain isolated and exclusive during apply; the utility does not claim protection against concurrent external writers after completion.

## Scope and safety

- Stacked on PR #686 exact head `20faa00620fb0ead5c59a952e2ed58161de31a32`.
- No SQL or migration changes.
- No R2 API calls or object writes.
- No QA/Production access or writes.
- No merge, deploy, reset or manual workflow dispatch.
