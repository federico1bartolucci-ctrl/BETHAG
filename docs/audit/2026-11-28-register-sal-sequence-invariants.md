# SAL sequence invariants — 2026-11-28

## Finding

The active Register form inserted `condominium_work_progress` directly. It validated the approved budget and paid amount, but did not apply the chronological and cumulative-percentage checks already present in `saveCondominiumWorkProgress()`.

A user could therefore create a SAL with a date before the preceding SAL, after the following SAL, or with a cumulative percentage that regressed/increased beyond a following SAL. The database trigger would select the latest dated row, so a malformed sequence could persist and produce a summary that no longer represents the intended cumulative SAL progression.

The active form also checked only the date string shape indirectly through the database; impossible dates and dates outside the work interval were not rejected with the same application-level validation.

## Correction

- Added `validateWorkProgressSequence()` as a shared pure validator.
- Wired the active Register `saveProgress()` handler to validate the current work's SAL sequence before inserting.
- Reused the same validator from `saveCondominiumWorkProgress()`.
- Validate actual calendar dates, work start/expected-end bounds, consecutive new SAL numbering, chronological order, and non-decreasing cumulative percentages.
- Preserve the database trigger as the authoritative owner of `progress_percent`.

## Runtime regression

`scripts/test-sal-progress-sequence-validation.mjs` covers valid insertion between existing SALs, percentage regression/inversion, date inversion, skipped numbering, impossible calendar dates, work date bounds, fractional SAL numbers, existing-row edit semantics, and wiring into both active Register and backend flows.

The test is registered exactly once in the full `npm test` chain.

## Scope and safety

No SQL or migration changes. No QA/Production access or writes. No Storage/R2 calls. No merge, deploy, reset, or manual workflow dispatch.
