# 1 December 2026 — Supabase Storage restore target bucket-name validation

## Audit finding

The restore safety guard rejected empty names, surrounding whitespace, slash/backslash paths, the R2 source bucket and the original Production bucket. It did not enforce the character set or maximum length used by Supabase Storage itself.

A deterministic reproduction showed that bethag#restore passed the previous guard even though the current Supabase Storage server validator rejects #. Names longer than 100 characters also passed the previous guard and would fail only after the restore had downloaded and staged the selected backup objects, when the target bucket was first accessed.

The current upstream implementation was checked at commit 226fd753d9d7a3f81e840e649678f3a4080eafcb:
https://github.com/supabase/storage/blob/226fd753d9d7a3f81e840e649678f3a4080eafcb/src/storage/limits.ts

Its isValidBucketName rule is 1–100 characters using:
^[A-Za-z0-9_!.*'() &$=@;:+,?-]*$

## Correction

- Add a Supabase-specific target bucket validator to scripts/storage-restore-target-safety.mjs.
- Enforce the upstream character set and 1–100 character length before Cloudflare lookup, S3 client construction, R2 staging or target access.
- Preserve the existing stricter operator rule rejecting leading/trailing whitespace and slash/backslash.
- Do not apply AWS's 3–63 character DNS bucket-name rule: Supabase Storage intentionally accepts a different set, including one-character names, uppercase, underscores and internal spaces.
- Keep the existing source/R2/original-bucket exclusion checks unchanged.

## Runtime regression

Extended the existing scripts/test-storage-restore-target-safety.mjs, already registered exactly once in npm test.

Coverage:
- reproduce the old guard accepting bethag#restore;
- reject #, %, bracket characters and names longer than 100 characters;
- accept Supabase-compatible one-character, uppercase, underscore, internal-space and 100-character names;
- preserve QA/Production/recovery identity and forbidden-bucket checks;
- preserve the validation-before-network/client construction ordering.

## Dependency and safety

- Draft stacked on PR #748 exact head aee3f6d114dc100e6abfa2f1ccca742911f54dad.
- No SQL or migration changes.
- No QA/Production API calls or writes.
- No Supabase, Cloudflare or R2 calls; no object staging or writes.
- No secrets or repository settings changed.
- No main changes, merge, deploy, reset or manual workflow dispatch.
- Exact-head Build and PostgreSQL CI required before closure.
- A real non-empty isolated restore remains a separate pending gate.
