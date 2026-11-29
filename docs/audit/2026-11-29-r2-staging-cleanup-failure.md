# R2 restore staging cleanup failures — 29 November 2026

## Finding

The R2 restore staging helper used best-effort cleanup in its failure path:

- it swallowed any error from `rm(directory, { recursive: true, force: true })`;
- the successful cleanup handle marked itself `cleaned = true` before `rm` completed.

A filesystem error could therefore leave private staged Storage documents in the runner's temporary directory without reporting that cleanup had failed. On the success path, a failed first cleanup also made the handle non-retryable.

This is a confidentiality and operational-recovery issue, not a target-data integrity bypass: the restore does not print a successful result when the success-path cleanup rejects, but the previous failure path could hide residual staged files.

## Reproduction

Extended `scripts/test-storage-restore-staging.mjs`:

1. Inject a source integrity failure after at least one staged file has been written.
2. Inject a persistent directory-removal failure.
3. Verify the returned error is an `AggregateError` containing both the original integrity failure and the cleanup failure, and identifies the remaining staging directory.
4. Verify the regression can observe the residual private file, then remove it using the real filesystem API.
5. Inject transient `EBUSY` failures and verify bounded cleanup retries.
6. Inject a success-path cleanup failure, then allow removal and call the same cleanup handle again; verify the handle remains retryable until removal succeeds.

## Correction

- Add a bounded three-attempt cleanup helper.
- Use the filesystem API's own retry options for transient recursive-removal failures.
- Do not mark the cleanup handle complete until directory removal succeeds.
- When staging itself fails and cleanup also fails, throw an `AggregateError` preserving both causes and report the staging directory that may contain private files.
- Preserve the existing rule that no target writes begin until every source blob has been staged and verified.

## Runtime regression

The existing `scripts/test-storage-restore-staging.mjs` is already registered exactly once in `npm test`; no duplicate test command was added.

New runtime markers:

- `PASS: R2 staging cleanup retries transient filesystem errors and remains retryable after failure.`
- `PASS: R2 staging failures surface cleanup errors instead of silently leaving private document files.`

## Scope and safety

- No SQL or migration changes.
- No R2 API calls or object writes.
- No Supabase QA/Production access or writes.
- No main changes, merge, deploy, reset or manual workflow dispatch.
- Draft branch stacked on PR #700 exact head `a1aa29491fc490e64f4f316d7f344247b6845213`.
- Exact-head CI is required before treating the correction as certified.
