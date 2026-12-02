# Ledger workspace/condominium scope guard — 2 December 2026

## Finding and baseline reproduction

The baseline RLS policy for `condominium_ledger_entries` authorizes writes by `workspace_id`. The table has independent foreign keys to `workspaces(id)` and `condominiums(id)`; those keys do not enforce that the condominium belongs to the supplied workspace.

The existing `trg_validate_ledger_scope` invokes `validate_condominium_ledger_scope()`, but that function only checks the workspace/condominium relationship indirectly when an optional reference is present (fiscal year, unit, member, supplier or document). When all those fields are NULL, it never reads the condominium row.

The baseline PGlite regression executes the actual baseline trigger function with the workspace-scoped ledger RLS contract. An authenticated manager allowed to insert in workspace A can insert a ledger row with a condominium owned by workspace B.

## Correction

The forward-only migration replaces `validate_condominium_ledger_scope()` while preserving all existing fiscal-year, unit, member, supplier and document checks. It adds an unconditional base check that the condominium's authoritative `workspace_id` equals the ledger row's `workspace_id`.

The function is `SECURITY DEFINER` with an empty `search_path` and fully schema-qualified table references. This is intentional: an accounting collaborator may have permission to manage ledger entries without having SELECT permission for the condominiums module. An invoker-security SELECT would be filtered by condominium RLS and could reject legitimate accounting-only users. The definer check reads only the authoritative workspace relationship, fails closed for mismatches, and does not expose the condominium row.

Direct EXECUTE remains revoked from PUBLIC, anon and authenticated; the existing service_role grant is preserved. The existing ledger trigger remains attached, so both INSERT and UPDATE are protected.

## Runtime regression

`scripts/test-ledger-insert-condominium-workspace-scope.mjs` is registered once in `npm test`. It:
- extracts and executes the actual baseline ledger-scope function;
- reproduces the cross-workspace INSERT before the proposed migration;
- applies the exact proposed function replacement in PGlite;
- verifies rejection for a foreign-workspace condominium hidden by RLS;
- verifies rejection when the caller can see both workspaces;
- verifies a valid same-workspace INSERT for an accounting-only role with no condominium SELECT privilege;
- verifies cross-workspace INSERT and UPDATE are rejected;
- verifies rejected writes leave no extra ledger rows;
- verifies the trigger function remains non-executable directly by authenticated while service_role retains EXECUTE.

## Scope and safety

- Migration remains in `supabase/rebuild/proposed-forward-migrations`, outside the frozen canonical migration chain.
- No new function, table, column, index, trigger or data rewrite.
- No QA/Production access or writes.
- No live Supabase, Storage or R2 calls.
- No secrets or environment changes.
- No merge, deploy, reset or manual workflow dispatch.

Exact-head GitHub Actions and PostgreSQL bootstrap are required before closure. Authenticated Final QA APP-01..APP-15 remains a separate release gate.
