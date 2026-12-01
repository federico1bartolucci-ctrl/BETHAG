# R2 restore rejects unsafe source object-key segments — 1 December 2026

## Finding and reproduction

The restore manifest validator rejected leading slashes, trailing slashes and backslashes, but it accepted keys containing dot segments or empty internal path segments.

Concrete payload accepted by the previous guard:

`workspace-a/../workspace-b/private.pdf`

The same gap applied to `workspace-a/./private.pdf` and `workspace-a//private.pdf`. These are ambiguous Storage object paths and must not be sent to a Supabase-compatible target API during recovery. S3 keys are opaque, but the application consumes these keys through Storage path/URL handling; restore must fail closed instead of relying on every downstream layer to preserve opaque-key semantics identically.

## Correction

- Export one shared `validateRestoreManifestObjects()` runtime validator from `scripts/storage-restore-target-inventory.mjs`.
- Reject empty path segments, `.`, `..`, backslashes, leading/trailing separators and ASCII control characters.
- Preserve valid nested keys, spaces and Unicode.
- Use the shared validator in target preflight/completion checks and in the restore entry point before source staging. This applies to both explicit dry-run and guarded apply.
- Keep blob-key prefix, digest and generation validation in the restore entry point.

## Runtime regression

Extended `scripts/test-storage-restore-resume.mjs`, already registered in `npm test`.

The regression:
- reproduces that the previous guard accepted `workspace-a/../workspace-b/private.pdf`;
- rejects dot-dot, dot, repeated slash, trailing slash, leading slash, backslash and NUL-containing keys;
- accepts a valid nested key containing a space;
- verifies the restore entry point invokes the shared validator before staging, including dry-run.

## Dependency and safety

- Isolated branch based on PR #701 exact certified head `c88f96c892e346103e2aef891991dbb5a7db4dea`.
- No SQL or canonical migration changes.
- No R2 API calls, target object writes, or Supabase QA/Production access.
- No secrets changes, merge, deploy, reset or manual workflow dispatch.
- Draft PR must remain stacked on #701 until exact-head Build/npm test and PostgreSQL bootstrap pass.
- The previous #701 exact-head CI remains valid only for its own SHA and is not transferred to this follow-up.
