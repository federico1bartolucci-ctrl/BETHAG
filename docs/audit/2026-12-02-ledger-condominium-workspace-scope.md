# Ledger workspace/condominium scope guard — 2 December 2026

## Finding and baseline reproduction

The baseline RLS policy for `condominium_ledger_entries` authorizes INSERT/UPDATE by `workspace_id`. The table has independent foreign keys to `workspaces(id)` and `condominiums(id)`; those keys do not enforce that the selected condominium belongs to the supplied workspace.

The existing `trg_validate_ledger_scope` invokes `validate_condominium_ledger_scope()`, but that function only checks the workspace/condominium relationship indirectly when an optional reference is present (fiscal year, unit, member, supplier or document). When all those fields are NULL, it never reads the condominium row.

The baseline PGlite regression reproduces the gap using the actual baseline trigger function and the same workspace-only ledger RLS contract: an authenticated manager allowed to insert in workspace A can insert a ledger row with a condominium owned by workspace B.

## Correction

The forward-only migration attaches the existing `validate_workspace_condominium_scope()` trigger function to `condominium_ledger_entries` for both INSERT and UPDATE.

That validator reads the authoritative condominium workspace and rejects:
- a condominium hidden by the caller's condominium RLS scope;
- a visible condominium whose workspace differs from the ledger row's workspace.

No new function, table, column, index, canonical migration or data rewrite is introduced.

## Runtime regression

`scripts/test-ledger-insert-condominium-workspace-scope.mjs` is registered once in `npm test`. It:
- extracts and executes the actual baseline ledger-scope function;
- reproduces the cross-workspace INSERT before the proposed migration;
- applies the exact proposed migration in PGlite;
- verifies rejection when the foreign condominium is hidden by RLS;
- verifies rejection when the caller can see both workspaces;
- verifies same-workspace INSERT remains valid;
- verifies cross-workspace UPDATE is rejected;
- verifies rejected writes leave no extra ledger rows.

## Scope and safety

- Migration remains in `supabase/rebuild/proposed-forward-migrations`, outside the frozen canonical migration chain.
- No QA/Production access or writes.
- No live Supabase, Storage or R2 calls.
- No secrets or environment changes.
- No merge, deploy, reset or manual workflow dispatch.

Exact-head GitHub Actions and PostgreSQL bootstrap are required before closure. Authenticated Final QA APP-01..APP-15 remains a separate release gate.
