# 1 December 2026 — Restore target helpers enforce the manifest object-key contract

## Reproduction

The disk-backed manifest parser validates Supabase object-key characters and path segments before source staging. The exported target-inventory helper also retains an array compatibility mode, but its \`validateManifestObjects()\` guard previously checked only non-empty keys, leading/trailing slashes, backslashes, SHA-256 and size. It accepted \`documents/../private.pdf\`, \`documents/bad#key.pdf\` and \`documents/bad%key.pdf\` when called directly with a manifest array.

The array-mode \`restoreMissingObjects()\` path also accepted a verified object carrying such a key and could pass it to \`PutObjectCommand\`. This created two validation contracts inside the same restore pipeline: the streamed manifest path was strict, while the exported helper compatibility path was weaker.

## Correction

- Export one \`isValidSupabaseStorageObjectKey()\` predicate from the manifest-store module. It applies the Supabase-supported character class, rejects leading/trailing separators and backslashes, rejects empty segments, exact \`.\`/\`..\` segments and ASCII control characters.
- Reuse the predicate in streamed manifest validation and target-inventory array validation.
- Prevalidate all entries in array-mode \`restoreMissingObjects()\` before the first target write; retain a per-item fail-closed check for async iterables. The production disk-backed manifest path is fully validated before source staging and target writes.
- Keep the restore manifest and target helper contract tests aligned with the shared predicate.

## Runtime regression

- \`scripts/test-storage-restore-manifest-store.mjs\` rejects dot, dot-dot, repeated separators and control-character keys during streamed parsing.
- \`scripts/test-storage-restore-resume.mjs\` proves \`inspectExistingRestoreTarget()\` rejects invalid array-mode keys before any target listing and \`restoreMissingObjects()\` rejects invalid verified arrays before any target write.
- Both tests are already registered exactly once in \`npm test\`.

## Dependency and safety

- PR #764 is now stacked directly on PR #752 exact head \`d930dd3560018ca1b231b676730b51dc2556fee7\`; #752 already includes #751 → #750 → #749 → #748 → #747 → #746 → #745 → #744 → #743 → #702.
- This branch adds only shared key validation and its tests/documentation; no canonical migration or live storage changes.
- No R2 API calls, target writes, QA/Production access, secrets changes, merge, deploy, reset or manual workflow dispatch.
- The earlier #764 head \`8ae0a82ba3d94500ce6f1cdc6e4c3bc6844098ed\` passed CI, but that result does not certify this rebased and expanded head. A new automatic exact-head Build and PostgreSQL 17 run is required.

## Release limitation

A real non-empty isolated R2-to-Supabase restore remains pending.
