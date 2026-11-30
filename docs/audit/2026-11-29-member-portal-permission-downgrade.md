# Portal permission downgrade — 2026-11-29

## Finding

The active member-edit flow updates the linked `portal_access` identity fields after a condominium member is saved. It previously did not update the stored Portal permission array.

The resident invitation Edge Function initially assigns different default grants by condominium qualification:

- `Proprietario`: documents, minutes, regulations, ordinary and extraordinary payments, assemblies and communications.
- `Inquilino`: ordinary payments, communications and regulations.

After an already-invited owner was changed to tenant in the condominium registry, the member row could be saved while the existing `portal_access.permissions` array retained owner-only grants. The Portal UI authorizes documents, minutes, assemblies and extraordinary payments directly from that persisted array. This left the tenant with permissions that no longer matched the member qualification.

The existing PR #709 fixes Portal target cardinality and zero-row outcomes, but its UPDATE payload did not include `permissions`; this finding is distinct from that guard.

## Reproduction

Starting Portal permissions:

`[documenti, verbali, regolamento, pagamenti_ordinari, pagamenti_straordinari, assemblee, comunicazioni]`

Change the linked member qualification from `Proprietario` to `Inquilino` and save the member.

The previous UPDATE changed name, email, apartment, condominium, active state and user ID, but omitted `permissions`. The stored array therefore retained `documenti`, `verbali`, `pagamenti_straordinari` and `assemblee`.

The new runtime regression executes that previous payload against a fixture and confirms the stale owner-only grants remain.

## Correction

- Read the current Portal permission array together with the unique Portal row ID.
- Apply `restrictPortalPermissionsForMemberQualification()` before the scoped Portal UPDATE.
- On tenant downgrade, intersect existing grants with the explicit tenant allow-list: ordinary payments, communications and regulations.
- Preserve existing owner grants when the qualification is Proprietario; do not silently expand a previously restricted account when a tenant becomes an owner.
- Normalize the legacy `pagamenti` permission to `pagamenti_ordinari`.
- Treat unknown qualifications and malformed permission payloads as no permissions (fail closed).
- Add a proposed PostgreSQL AFTER UPDATE trigger on condominium member qualification changes. The trigger runs in the member-write transaction. It uses a private SECURITY DEFINER function with an empty search_path. Authenticated callers must pass `private.can_manage_workspace_module(workspace_id, 'condomini')`; trusted `service_role` restore operations are recognized through the JWT role claim. It bypasses the separate Portal-module RLS policy only to remove grants; it never changes Portal identity fields or adds permissions.
- On tenant downgrade, the trigger intersects existing grants with the explicit tenant allow-list. Unknown/missing qualifications and malformed permission arrays clear grants. Owner promotion never auto-adds permissions.
- Apply the same policy to the administrator's local Portal state so it cannot display stale owner-only grants after a successful member edit.

The policy is monotonic: this change can revoke disallowed permissions but never silently grant a new permission.


## Follow-up diagnosis: canonical Portal trigger interaction

The first PostgreSQL 17 run on exact head eca36afd0c221ca41640b7fa4bdf7eb58b7507a9 passed the authenticated owner-to-tenant downgrade, then failed the tenant-to-owner promotion assertion. This was a real integration gap, not an array-order assertion.

The canonical trigger chain explains the result:

1. trg_sync_portal_after_member_change runs after a member data update and copies NEW.data into portal_access.data.
2. That Portal UPDATE fires trg_portal_member_permissions before the row is written.
3. Its canonical private.apply_portal_member_permissions() function unconditionally replaced an owner's permissions with the full owner default list on every qualifying Portal UPDATE.
4. The proposed downgrade trigger runs before the member-sync trigger alphabetically, so its earlier no-op on owner promotion did not prevent the later Portal trigger from re-granting owner-only permissions.

The proposed migration now replaces private.apply_portal_member_permissions() while preserving its SECURITY DEFINER trigger role and existing INSERT defaults. On UPDATE it intersects the previously persisted grants with the requested grants and the current qualification allow-list. A tenant-to-owner promotion therefore preserves the tenant's existing restricted set; it does not silently expand it. Unknown qualifications and malformed permission arrays fail closed. Explicit permission-only administration remains separate because the canonical trigger is not fired by an UPDATE that changes only permissions.

The PGlite regression now installs the canonical member-to-Portal AFTER trigger and Portal BEFORE trigger before applying the proposed migration. It verifies the complete trigger chain, not only the new downgrade trigger. The PostgreSQL 17 shell regression already exercises the same canonical trigger chain and retains the promotion assertion.

## Runtime regression

Added `scripts/test-member-portal-permission-downgrade.mjs` and registered it exactly once in `npm test`.

Coverage:
- reproduces the old owner-to-tenant stale-grant behavior;
- executes the proposed trigger in PGlite under an authenticated role with RLS enabled;
- verifies the permission restriction occurs in the same member UPDATE transaction;
- verifies workspace and member scoping, malformed stored grants, unknown qualification, and no-existing-Portal-row behavior;
- restricts tenant permissions to the allow-list;
- normalizes the legacy ordinary-payments alias;
- does not auto-grant permissions on tenant-to-owner promotion;
- fails closed for unknown qualifications and malformed stored arrays;
- verifies the active backend update reads and writes permissions;
- verifies local Portal state uses the same policy.

## CI diagnostics

The first Build on superseded head `7e68a76ce513b87384bd179539ec0fed29fbceaa` failed in `scripts/test-member-save-partial-portal-sync.mjs`: its source assertion still expected `select("id")` after the active Portal target lookup was expanded to `select("id, permissions")`. The separate PostgreSQL bootstrap job passed on that superseded head.

The assertion was corrected to require the new projection. The failed result is retained and is not transferred to the current head. The current exact-head Build must complete after this correction.

The next exact-head Build on `c139e41d71b18fd490431f2a95e09c44555f62ce` reached the new regression and failed only because the test compared JSON permission-array order literally. The actual tenant permission set was correct; PostgreSQL JSON aggregation returned the same allowed values in a different order. The assertion now compares sorted sets on a new commit. The PostgreSQL bootstrap job on that superseded run was still in progress at the time of diagnosis; no final result is transferred to the new head.

The Build on superseded head `1784dc74adada71baac21cc6e29c0ecfb44bcd09` then failed because PGlite's query result did not expose the `rowCount` property used by one RLS-denial assertion. The persisted-permissions assertion already proves the direct update was denied, so the non-portable row-count assertion was removed. The separate PostgreSQL bootstrap was still in progress at diagnosis; no final result is transferred to the current head.

The Build on superseded head `aedd0da2519c109fd0445037d845c0f2ba633d54` reached the new RLS preconditions. The authorization helper returned true, but the test asserted a row from `UPDATE ... RETURNING` without defining a SELECT policy on the member fixture; the returned row count was therefore not a valid commit assertion. The test now performs the authorized UPDATE without RETURNING and reads the persisted member row as the fixture owner before checking Portal grants. The current exact-head run must establish whether the trigger itself updates the Portal row.

The Build on superseded head `8ceded497e8b02f73dfbca319b58bbbc6b16dbf4` showed the fixture's member UPDATE policy returned zero rows even though the standalone condominium-module authorization helper returned true. The trigger therefore had not been reached. The PGlite fixture now allows the member UPDATE and tests the trigger's own authorization guard explicitly: a matching condominium claim succeeds, while a mismatched workspace claim must raise `PORTAL_PERMISSION_SYNC_FORBIDDEN` and roll back. This is a test-fixture correction; the production member-table RLS policy is unchanged.

## PostgreSQL 17 integration regression

The existing `test:member-owner-reference-concurrency` PostgreSQL 17 entry point now also applies the proposed permission trigger to the dedicated `bethag_clean_install_test` database and creates an isolated third member/Portal fixture. It verifies:
- a collaborator with `condomini` but not `portale` cannot directly update the Portal row under RLS;
- the authenticated member downgrade still removes owner-only grants through the private trigger in the same PostgreSQL transaction;
- tenant-to-owner promotion does not restore permissions automatically;
- an authenticated JWT without the condominium module grant is rejected by the trigger and the member update rolls back;
- trusted `service_role` restore updates still enforce the tenant allow-list.

The script refuses any database URL other than the dedicated local PostgreSQL 17 clean-install test database, refuses fixture collisions, and removes the fixture and proposed trigger/function on exit. No workflow definition was changed; the existing PostgreSQL 17 CI step invokes this script.

The Build on superseded head `e9b3deeaf3fe72de56cf88c181b59d8dc015c22d` still found that the PGlite member UPDATE affected no row. The fixture had an UPDATE policy but no SELECT policy; PostgreSQL applies row visibility when an UPDATE identifies rows. Added explicit SELECT policies to the fixture while retaining a Portal UPDATE policy that denies the collaborator's direct write. The production RLS policies are unchanged. The exact-head rerun must now exercise the trigger after a visible, authorized member update.

The PostgreSQL 17 run on superseded head `c123d5f3bbaad3a0e59bd1d7f... ` reached the new integration fixture and **PASSed the critical authenticated-RLS downgrade**: the collaborator's direct Portal UPDATE was blocked, then the member qualification UPDATE committed and the SECURITY DEFINER trigger removed the owner-only grants. The run then failed in the promotion assertion because it compared JSONB arrays in order; `jsonb_agg(DISTINCT)` does not guarantee order. The assertion now compares containment plus array length. The service-role and explicit authorization-rollback checks remain pending on the next exact head.

The PGlite runtime regression and the full `Test fresh PostgreSQL bootstrap` Build step subsequently **PASSed** on superseded head `916be69c7b33f227d046c66ffd84d25130d6e8e8`. The same run also passed the Build step; browser smoke and the separate PostgreSQL 17 rehearsal were still running at that point. The exact current head remains `7b335de1d72c6f9ff02be5710d591e1c320bff06` and requires its own final CI result.

## Dependency and safety

Stacked on PR #709 exact head `03a5fbb35d793010c4748e92891e86101c5538b5`, which has exact-head Build and PostgreSQL bootstrap SUCCESS. This branch does not modify PR #709.

No QA or Production access/writes. No canonical migration changes. No main changes. No merge, deploy, reset or manual workflow dispatch.

Migration: `supabase/rebuild/proposed-forward-migrations/20261129195200_restrict_portal_permissions_on_member_qualification.sql`. It is not in `supabase/migrations/` and does not change the canonical chain.

The new exact-head CI is required before this finding can be closed. Authenticated Final QA APP-01..APP-15 remains a separate release gate.


## Exact-head correction attempt

- Superseded head eca36afd0c221ca41640b7fa4bdf7eb58b7507a9, Build run #46299812101: Build job PASS; PostgreSQL bootstrap FAIL at the tenant-to-owner promotion assertion. The log showed the tenant allow-list was expanded by the canonical Portal permission trigger after the new downgrade trigger ran.
- The correction replaces the canonical private.apply_portal_member_permissions() update behavior with a monotonic intersection and extends the PGlite fixture to include the existing trg_sync_portal_after_member_change -> trg_portal_member_permissions chain. The next exact-head Build and PostgreSQL 17 run must certify this correction; no result is transferred from the superseded head.


## Exact-head service-role authorization diagnostic

- Head 3527a76d2b72dcab5909f9045a8238216de43211: Build **PASS**; PostgreSQL 17 bootstrap **FAIL** after the authenticated downgrade and tenant-to-owner no-auto-grant assertions had passed. The remaining failure occurred in the service-role restore portion of the shell integration test: the trigger returned PORTAL_PERMISSION_SYNC_FORBIDDEN.
- The shell test now uses set_config for the service-role JWT GUCs, includes the fixture subject, prints the value returned by auth.jwt()->>'role', and asserts that the trusted role claim is visible before exercising the restore path. This distinguishes a fixture/JWT setup problem from a migration authorization defect. The next exact-head PostgreSQL run must resolve the diagnostic before the PR can be certified.


## Exact-head service-role diagnostic correction

- Superseded head 0bcec97cee71e269463db4387ded03c3fef8b252: Build **PASS**; PostgreSQL 17 bootstrap **FAIL** in the diagnostic itself. The script attempted to call auth.jwt() directly after SET ROLE service_role, but that role intentionally lacks USAGE on schema auth. This was a test-observation error, not evidence that the trigger rejected the service-role claim.
- The diagnostic now sets and reads the transaction-local JWT claims as the database owner before switching to service_role. It then performs the restore update as service_role, while the trigger itself continues to call auth.jwt() inside its existing SECURITY DEFINER context. The next exact-head run must verify the service-role path.


## Exact-head claim-context diagnosis and correction

- Head 9ad8e6186da1d69d5a9a6126262b62da403d64ff: Build **PASS**; PostgreSQL 17 bootstrap **FAIL** in the diagnostic. The isolated auth.jwt() helper returned an empty object even though the PostgREST claim GUCs had been set.
- The proposed trigger now reads the two PostgREST claim representations directly: request.jwt.claim.role and request.jwt.claims ->> role. These are populated by PostgREST from the validated JWT. If both are present but disagree, the trigger fails closed and does not grant the service-role bypass. If only one is present, it is used. The workspace-admin permission check remains the fallback for authenticated users.
- The PostgreSQL 17 shell regression now sets both claims consistently for the service-role path, verifies them before switching database role, and sets an authenticated claim while using the service_role database role for the negative authorization test. This proves the trigger trusts the signed request claim, not the SQL role alone. The next exact-head run must certify the change.


## Exact-head static regression correction

- Head f1322ec291c8ab81db014b9c8c9877b3d696a010: the Build job failed in the PostgreSQL owner-reference test's static source assertion, which still required the superseded auth.jwt()->>'role' expression. The migration had intentionally moved to the two PostgREST claim GUCs and consistency check. This was an obsolete test expectation, not a SQL runtime failure.
- Updated the static regression to require both request.jwt.claim.role and request.jwt.claims and to verify that conflicting representations fail closed. The exact-head PostgreSQL 17 run remains independently required.
