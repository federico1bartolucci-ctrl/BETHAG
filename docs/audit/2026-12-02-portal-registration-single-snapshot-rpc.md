# Portal registration: workspace-scoped single-statement listing — 2026-12-02

## Finding

The current main branch loads assigned and unassigned portal registration requests with two parallel PostgREST queries. Each request receives its own PostgreSQL statement snapshot. If a request is reassigned from unassigned to the selected workspace between those statements, it can be absent from both result sets until the next refresh. The current effect also leaves the previous workspace's request list visible when the new workspace query fails.

The older stacked PR chain (#151, #677, #398, #759) contains useful pagination and workspace-state work, but its merge base is 148 commits behind the current main head. This change starts from the current main head and consolidates the behavior rather than extending that stale stack.

## Correction

A proposed forward migration adds `public.list_portal_registration_requests(workspace_id, after_id, page_size)`.

- The function is SECURITY INVOKER with an empty search_path.
- It requires an authenticated user and checks `private.can_manage_workspace_module(workspace_id, 'portale')` inside the function.
- It selects assigned requests and matching unassigned requests in one SQL statement per page.
- It preserves manual resolution for identical condominium names across workspaces.
- It excludes archived condominiums and non-actionable statuses.
- It uses UUID keyset pagination with a maximum page size of 1,000.
- EXECUTE is granted only to authenticated; PUBLIC, anon and service_role are revoked.
- The migration is in `supabase/rebuild/proposed-forward-migrations`; the canonical migration chain is unchanged.

The frontend uses only this RPC, validates every returned row and cursor, and fails closed on malformed or cross-workspace results. Workspace-tagged UI state hides a previous workspace's rows immediately on switching and exposes a visible error when loading fails.

## Verification

- `npm test`: runtime RPC-client pagination, workspace filtering, fail-closed response validation and workspace-switch state regressions.
- PostgreSQL 17 CI job: applies the proposed migration to the disposable clean-install database and checks authorization, cross-workspace isolation, same-name handling, archived-condominium exclusion, 1,000-row keyset pagination and function ACLs.
- Existing browser smoke and the full project test chain remain enabled.

## Snapshot boundary

Each page is produced by one SQL statement and therefore one PostgreSQL statement snapshot. This removes the specific gap between the previous parallel assigned/unassigned queries. It is not a repeatable-read snapshot across all pages: rows inserted with an ID behind an already-consumed cursor are intentionally deferred until the next refresh. A full multi-page snapshot would require a separately materialized snapshot token and is not claimed here.

## Safety

No QA or Production database, Storage bucket, R2 object, secret, canonical migration, merge, deployment or reset is touched. The PR is Draft and targets the current main branch head.
