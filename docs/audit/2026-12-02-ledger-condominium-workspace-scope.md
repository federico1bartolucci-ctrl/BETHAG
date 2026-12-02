# Ledger workspace/condominium scope guard — 2 December 2026

## Finding and baseline reproduction

The baseline RLS policy for `condominium_ledger_entries` authorizes writes by `workspace_id`. The table has independent foreign keys to `workspaces(id)` and `condominiums(id)`; those keys do not enforce that the condominium belongs to the supplied workspace.

The existing `trg_validate_ledger_scope` invokes `validate_condominium_ledger_scope()`, but that function only checks the workspace/condominium relationship indirectly when an optional reference is present (fiscal year, unit, member, supplier or document). When all those fields are NULL, it never reads the condominium row.

The baseline PGlite regression executes the actual baseline trigger function with the workspace-scoped ledger RLS contract. An authenticated manager allowed to insert in workspace A can insert a ledger row with a condominium owned by workspace B.

## Correction

The forward-only migration replaces `validate_condominium_ledger_scope()`, preserving its fiscal-year, unit, member, supplier and document checks and adding an unconditional base workspace/condominium check.

The function is `SECURITY DEFINER` with an empty `search_path` and fully schema-qualified references. This is required to preserve valid accounting-only collaborators who may manage ledger entries without SELECT access to the condominiums module. An invoker-security lookup would be hidden by condominium RLS and could reject legitimate writes.

The definer check reads only the authoritative condominium workspace. Missing and cross-workspace condominium IDs return the same generic error, avoiding an existence oracle across workspaces. Direct EXECUTE remains revoked from PUBLIC, anon and authenticated; the existing service_role grant is preserved. The existing ledger trigger remains attached, protecting both INSERT and UPDATE. No new trigger, table, column, index or data rewrite is introduced.

## Runtime regression

`scripts/test-ledger-insert-condominium-workspace-scope.mjs` is registered once in `npm test`. It:
- extracts and executes the actual baseline ledger-scope function;
- reproduces the cross-workspace INSERT before the proposed migration;
- applies the exact proposed function replacement in PGlite;
- rejects a foreign-workspace condominium hidden by RLS;
- rejects a visible but mismatched condominium with the same non-disclosing error;
- proves an accounting-only role with no condominium SELECT privilege can still insert a valid same-workspace ledger row;
- rejects cross-workspace INSERT and UPDATE;
- verifies rejected writes leave no extra ledger rows;
- verifies authenticated cannot directly execute the trigger function and service_role retains EXECUTE.

## Scope and safety

- Migration remains in `supabase/rebuild/proposed-forward-migrations`, outside the frozen canonical migration chain.
- No new function, table, column, index, trigger or data rewrite.
- No QA/Production access or writes.
- No live Supabase, Storage or R2 calls.
- No secrets or environment changes.
- No merge, deploy, reset or manual workflow dispatch.

Exact-head GitHub Actions and PostgreSQL bootstrap are required before closure. Authenticated Final QA APP-01..APP-15 remains a separate release gate.
