# Existing SAL lookup must fail closed — 2026-12-02

## Finding and reproduction

The legacy application still calls `saveCondominiumWorkProgress()` from both the ordinary SAL save flow and the "Salva + Contabilità" flow in `src/main.tsx`.

That backend helper queried the existing SAL row with `maybeSingle()` but destructured only `data`, discarding the returned `error`. If the read failed (for example, a transport error or an RLS/query failure), `data` was null and the helper treated the SAL as absent.

The function could then proceed into ledger insertion/update and `upsert`. In particular, an existing SAL with a linked ledger entry could bypass the guard that preserves the accounting link, because the failed read hid `ledger_entry_id`.

The regression reproduces the old data-only destructuring with a failed lookup and confirms that the old branch decision proceeds as if the row did not exist.

## Correction

- Extract the existing-row lookup into `loadExistingWorkProgress()`.
- Propagate every PostgREST/transport error before any ledger, SAL or work mutation.
- Preserve the exact existing row, including `ledger_entry_id`, when the read succeeds.
- Continue to treat a genuinely empty, error-free lookup as a new SAL.

This is a fail-closed read guard; it does not change the accounting workflow or migration schema.

## Runtime regression

Added `scripts/test-work-progress-existing-read-fail-closed.mjs`, registered exactly once in `npm test`.

Coverage:
- baseline reproduction of the ignored lookup error;
- rejection of the same error by the corrected helper;
- proof that no downstream write decision is reached after a failed read;
- successful existing-row lookup preserves the ledger link;
- successful empty lookup remains a valid new-SAL case;
- backend wiring and ordering before all write operations.

## Scope and safety

- Updated the existing isolated Draft PR #344 branch; no duplicate PR was opened.
- No SQL or canonical migration changes.
- No QA/Production access or writes; no live Supabase, Storage or R2 calls.
- No secrets or environment changes.
- No merge, deploy, reset or manual workflow dispatch.
- PR #344 remains based on its existing historical base and must still be reconciled with current main before integration.
