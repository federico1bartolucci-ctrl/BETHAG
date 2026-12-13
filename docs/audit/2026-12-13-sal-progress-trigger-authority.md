# SAL progress percentage remains database-trigger owned

## Finding

The active `RegisterPage.saveProgress()` previously inserted a new SAL row, then summed every existing SAL `percentage` with the new percentage and wrote that sum to `condominium_works.progress_percent`.

That conflicts with the canonical database trigger `public.sync_condominium_work_financial_summary()`, which sets `progress_percent` to the percentage of the latest SAL ordered by `progress_date DESC, progress_no DESC, created_at DESC`. The backend `saveCondominiumWorkProgress()` also treats SAL percentages as cumulative: it rejects a percentage lower than the previous SAL or higher than the next SAL.

Reproduction: existing SALs at 30% and 50%, followed by a new cumulative SAL at 70%. The trigger sets 70%; the former UI sum calculated 150% and clamped it to 100%, falsely showing the work as complete.

## Correction

The functional correction is already present in current `main`: the active Register flow uses `insertWorkProgressRecord()`, retains amount and duplicate-number validation, and no longer writes a client-side percentage sum or a second parent-work update. The parent summary remains owned by the database trigger.

## Regression coverage

`scripts/test-sal-progress-percent-trigger-authority.mjs` is added to `npm test`. It reproduces the former 30% + 50% + 70% = 100% overwrite, verifies the latest-SAL trigger result remains 70%, verifies exactly one SAL insert is issued, and verifies insert-error propagation. The existing pre-insert validation test also asserts that the client does not update the parent percentage.

## Integration and safety

The helper and active Register code were already integrated in `main`; this PR is reduced to the missing focused regression and its audit record. No SQL, migration, QA, Production, Storage or R2 changes are included.