import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

const pgHost = process.env.PGHOST || "";
const pgPort = process.env.PGPORT || "";
const pgUser = process.env.PGUSER || "";
const pgDatabase = process.env.PGDATABASE || "";
assert.ok(["localhost", "127.0.0.1", "::1"].includes(pgHost),
  "Refusing non-loopback PGHOST; this bootstrap test may only use disposable local PostgreSQL.");
assert.equal(pgPort, "5432", "This bootstrap test requires the isolated CI PostgreSQL port 5432.");
assert.equal(pgUser, "postgres", "This bootstrap test requires the disposable local postgres role.");
assert.equal(pgDatabase, "bethag_test", "This bootstrap test may only modify the disposable bethag_test database.");

const directory = "supabase/migrations";
const migrationFiles = [
  "20261017000001_bethag_baseline_schema.sql",
  "20261017000002_bethag_baseline_indexes_views.sql",
  "20261017000003_bethag_baseline_functions.sql",
  "20261017000004_bethag_baseline_security.sql",
  "20261017000005_bethag_baseline_grants.sql",
];
const incrementalMigrations = [
  "20261022202747_harden_close_member_transfer_search_path.sql",
  "20261022210629_restrict_private_function_public_execute.sql",
  "20261022210630_harden_default_privileges_and_private_execute.sql",
  "20261022213544_restrict_close_member_transfer_execute.sql",
  "20261022233440_align_public_function_execute.sql",
  "20261023000001_revoke_authenticated_maintain.sql",
  "20261023000002_revoke_default_maintain.sql",
  "20261023000003_revoke_service_role_maintain.sql",
  "20261023000004_application_default_table_privileges.sql",
  "20261023000733_use_invoker_for_close_transfer_rpc.sql",
  "20261027100000_revoke_public_execute_from_transfer_closure_helpers.sql",
  "20261027110000_repair_service_role_transfer_invoker_path.sql",
  "20261028100000_fix_collaborator_module_permission_boolean.sql",
  "20261102100100_add_workspace_member_profile_data.sql",
  "20261102100200_preserve_server_owned_condominium_archive_state.sql",
  "20261104130000_reconcile_qa_security_and_coowner_rpcs.sql",
  "20261105010000_reconcile_postgres_public_table_default_acl.sql",
  "20261105020000_revoke_public_execute_from_public_trigger_functions.sql",
  "20261105030000_reconcile_postgres_public_function_sequence_default_acl.sql",
  "20261105050000_reconcile_portal_registration_upsert.sql",
];
const productionForwardMigrations = [
  "20261102151610_harden_live_production_acl_and_transfer_invoker.sql",
  "20261102200855_restore_secure_communication_recipient_rpc_execute.sql",
  "20261103070901_grant_service_role_private_resend_event_rpc.sql",
];
const expectedFiles = [...migrationFiles, ...incrementalMigrations, ...productionForwardMigrations].sort();
const actualFiles = (await readdir(directory)).filter((name) => name.endsWith(".sql")).sort();
assert.deepEqual(actualFiles, expectedFiles, "Expected the five baseline migrations followed by the reviewed incremental migrations.");
const migrationsToApply = migrationFiles;

function psql(args, input) {
  return execFileSync("psql", ["-X", "-v", "ON_ERROR_STOP=1", ...args], {
    encoding: "utf8",
    stdio: ["pipe", "pipe", "inherit"],
    input,
  });
}

const grantSql = await readFile(path.join(directory, migrationFiles[4]), "utf8");
const roles = new Set(["anon", "authenticated", "service_role", "authenticator", "supabase_admin"]);
for (const pattern of [
  /\bTO\s+(?:"((?:""|[^"])*)"|([a-z_][a-z0-9_$]*))/gi,
  /\bFOR\s+ROLE\s+(?:"((?:""|[^"])*)"|([a-z_][a-z0-9_$]*))/gi,
]) {
  for (const match of grantSql.matchAll(pattern)) {
    const role = (match[1] ?? match[2]).replace(/""/g, '"');
    if (!["PUBLIC", "public", "postgres"].includes(role)) roles.add(role);
  }
}

const bootstrapSql = [
  "CREATE SCHEMA IF NOT EXISTS auth;",
  "CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY);",
  "CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT NULLIF(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';",
  "CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS 'SELECT NULL::text';",
  "CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS 'SELECT ''{}''::jsonb';",
  ...[...roles].sort().filter((role) => role !== "postgres").map((role) => {
    const identifier = role.replace(/"/g, '""');
    const literal = role.replace(/'/g, "''");
    return `DO $role$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${literal}') THEN CREATE ROLE "${identifier}" NOLOGIN; END IF; END $role$;`;
  }),
].join("\n");
psql(["-c", bootstrapSql]);

for (const filename of migrationsToApply) {
  console.log(`Applying ${filename} to isolated PostgreSQL...`);
  psql(["-f", path.join(directory, filename)]);
}

const query = `
SELECT json_build_object(
  'tables', (SELECT count(*)::int FROM information_schema.tables WHERE table_schema IN ('public','private') AND table_type = 'BASE TABLE'),
  'columns', (SELECT count(*)::int FROM information_schema.columns WHERE table_schema IN ('public','private')),
  'constraints', (SELECT count(*)::int FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname IN ('public','private') AND c.contype <> 't'),
  'exclusion_constraints', (SELECT count(*)::int FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname IN ('public','private') AND c.contype = 'x'),
  'indexes', (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='i'),
  'views', (SELECT count(*)::int FROM information_schema.views WHERE table_schema IN ('public','private')),
  'functions', (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','private') AND p.prokind IN ('f','p')),
  'policies', (SELECT count(*)::int FROM pg_policies WHERE schemaname IN ('public','private')),
  'rls_enabled_tables', (SELECT count(*)::int FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname IN ('public','private') AND t.relkind IN ('r','p') AND t.relrowsecurity),
  'rls_policy_tables', (SELECT count(DISTINCT schemaname || '.' || tablename)::int FROM pg_policies WHERE schemaname IN ('public','private')),
  'triggers', (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','private') AND NOT t.tgisinternal),
  'btree_gist', (SELECT count(*)::int FROM pg_extension WHERE extname='btree_gist'),
  'relation_owners', (
    SELECT json_object_agg(owner, object_count ORDER BY owner)
    FROM (
      SELECT pg_get_userbyid(c.relowner) AS owner, count(*)::int AS object_count
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname IN ('public','private') AND c.relkind IN ('r','p','v','m','S','f')
      GROUP BY pg_get_userbyid(c.relowner)
    ) owners
  ),
  'function_owners', (
    SELECT json_object_agg(owner, object_count ORDER BY owner)
    FROM (
      SELECT pg_get_userbyid(p.proowner) AS owner, count(*)::int AS object_count
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname IN ('public','private') AND p.prokind IN ('f','p')
      GROUP BY pg_get_userbyid(p.proowner)
    ) owners
  ),
  'schema_owners', (
    SELECT json_object_agg(schema_name, owner ORDER BY schema_name)
    FROM (
      SELECT n.nspname AS schema_name, pg_get_userbyid(n.nspowner) AS owner
      FROM pg_namespace n WHERE n.nspname IN ('public','private')
    ) owners
  )
)::text;
`;
const result = psql(["-A", "-t", "-c", query], undefined).trim();
const inventory = JSON.parse(result);
const expected = {
  tables: 47,
  columns: 626,
  constraints: 304,
  exclusion_constraints: 1,
  indexes: 257,
  views: 1,
  functions: 171,
  policies: 103,
  rls_enabled_tables: 47,
  rls_policy_tables: 47,
  triggers: 146,
  btree_gist: 1,
  relation_owners: { postgres: 48 },
  function_owners: { postgres: 171 },
  schema_owners: { private: "postgres", public: "pg_database_owner" },
};
assert.deepEqual(inventory, expected, "Five-file baseline inventory differs from the Production catalog.");
console.log(JSON.stringify({ bootstrap: "BASELINE_ONLY_PASS", engine: "PostgreSQL", applied_migrations: migrationFiles, inventory }, null, 2));

// Validate least-privilege ACL properties before incremental hardening can mask
// a defect in the five-file baseline itself.
const baselineAclSql = `
SELECT json_build_object(
  'authenticated_crud', json_build_object(
    'select', (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND has_table_privilege('authenticated',c.oid,'SELECT')),
    'insert', (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND has_table_privilege('authenticated',c.oid,'INSERT')),
    'update', (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND has_table_privilege('authenticated',c.oid,'UPDATE')),
    'delete', (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND has_table_privilege('authenticated',c.oid,'DELETE'))
  ),
  'authenticated_maintain_relations', (
    SELECT count(*)::int
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','v','m')
      AND has_table_privilege('authenticated', c.oid, 'MAINTAIN')
  ),
  'service_role_maintain_relations', (
    SELECT count(*)::int
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
      AND has_table_privilege('service_role', c.oid, 'MAINTAIN')
  ),
  'default_maintain_grants', (
    SELECT count(*)::int
    FROM pg_default_acl d
    CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    WHERE d.defaclobjtype='r'
      AND a.grantee IN ('anon'::regrole, 'authenticated'::regrole)
      AND a.privilege_type='MAINTAIN'
  ),
  'public_function_execute_targets', (
    SELECT array_agg(n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' ORDER BY n.nspname, p.proname, pg_get_function_identity_arguments(p.oid))
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    WHERE n.nspname IN ('public','private') AND a.grantee=0 AND a.privilege_type='EXECUTE'
  )
)::text;`;
const baselineAcl = JSON.parse(psql(["-A", "-t", "-c", baselineAclSql], undefined).trim());
assert.deepEqual(baselineAcl.authenticated_crud, { select: 47, insert: 41, update: 41, delete: 42 }, "Five-file baseline current-table CRUD grants must match the reviewed Production-aligned target.");
assert.equal(baselineAcl.authenticated_maintain_relations, 0, "Five-file baseline must not grant MAINTAIN to authenticated.");
assert.equal(baselineAcl.service_role_maintain_relations, 0, "Five-file baseline must not grant MAINTAIN to service_role.");
assert.equal(baselineAcl.default_maintain_grants, 0, "Five-file baseline must not create unsafe default MAINTAIN grants.");
assert.deepEqual(baselineAcl.public_function_execute_targets, [
  "private.check_condominium_member_transfer_closure(p_transfer_id uuid)",
  "public.check_condominium_member_transfer_closure(p_transfer_id uuid)",
  "public.normalize_zero_ownership_owner()",
  "public.preserve_closing_condominium_member_history()",
], "Five-file baseline PUBLIC EXECUTE ACL differs from the approved four-function exception set.");
console.log(JSON.stringify({ baseline_acl_validation: "PASS", checks: baselineAcl }, null, 2));

// Reproduce the current Production chronology around the clean baseline:
// the historical canonical head is already in Production, three exact forward
// migrations were applied after the previous freeze, and nineteen canonical
// increments remain to be tracked/applied. The versions are not all greater
// than the current live ledger head, so order is explicitly evidence-driven.
const alreadyAppliedCanonicalHead = incrementalMigrations[0];
const pendingCanonicalMigrations = incrementalMigrations.slice(1);
console.log("Applying the existing canonical Production head " + alreadyAppliedCanonicalHead + " to clean bootstrap...");
psql(["-f", path.join(directory, alreadyAppliedCanonicalHead)]);

for (const filename of productionForwardMigrations) {
  console.log("Applying exact Production-forward migration " + filename + " to isolated PostgreSQL...");
  psql(["-f", path.join("supabase/rebuild/production-forward-migrations", filename)]);
}

for (const filename of pendingCanonicalMigrations) {
  console.log("Applying pending canonical migration " + filename + " after the three live Production-forward migrations...");
  psql(["-f", path.join(directory, filename)]);
}
const finalInventory = JSON.parse(psql(["-A", "-t", "-c", query], undefined).trim());
assert.deepEqual(
  finalInventory,
  { ...expected, columns: expected.columns + 1, functions: expected.functions + 2, triggers: expected.triggers + 1, function_owners: { postgres: expected.functions + 2 } },
  "Incremental migrations changed the expected structural inventory beyond the one collaborator metadata column, one co-owner trigger and one portal upsert helper.",
);
console.log(JSON.stringify({ incremental_hardening: "PASS", existing_production_head: alreadyAppliedCanonicalHead, production_forward_migrations: productionForwardMigrations, pending_canonical_migrations: pendingCanonicalMigrations, inventory: finalInventory }, null, 2));

const aclChecksSql = `
WITH target_tables(table_name) AS (
  VALUES
  ('communication_recipients'), ('condominium_accounting_settings'),
  ('condominium_allocation_intakes'), ('condominium_allocation_rules'),
  ('condominium_audit_log'), ('condominium_budgets'),
  ('condominium_consumption_readings'), ('condominium_creation_intakes'),
  ('condominium_expense_allocations'), ('condominium_fiscal_carryover_compensations'),
  ('condominium_fiscal_carryovers'), ('condominium_fiscal_years'),
  ('condominium_fund_availability'), ('condominium_funds'),
  ('condominium_installments'), ('condominium_insurance_policies'),
  ('condominium_ledger_entries'), ('condominium_legal_cases'),
  ('condominium_member_transfers'), ('condominium_millesimal_tables'),
  ('condominium_millesimal_values'), ('condominium_payment_movements'),
  ('condominium_register_items'), ('condominium_suppliers'),
  ('condominium_tax_obligations'), ('condominium_unit_transformation_items'),
  ('condominium_unit_transformations'), ('condominium_units'),
  ('condominium_work_documents'), ('condominium_work_events'),
  ('condominium_work_progress'), ('condominium_works'),
  ('portal_registration_requests'), ('user_security_settings')
),
default_acl_maintain AS (
  SELECT count(*)::int AS n
  FROM pg_default_acl d
  CROSS JOIN LATERAL aclexplode(d.defaclacl) a
  WHERE d.defaclnamespace = 'public'::regnamespace
    AND d.defaclobjtype = 'r'
    AND d.defaclrole = 'postgres'::regrole
    AND a.grantee IN ('anon'::regrole, 'authenticated'::regrole)
    AND a.privilege_type = 'MAINTAIN'
)
SELECT json_build_object(
  'target_table_count', (SELECT count(*)::int FROM target_tables),
  'authenticated_maintain_grants', (
    SELECT count(*)::int
    FROM target_tables t
    JOIN pg_class c ON c.relname=t.table_name
    JOIN pg_namespace n ON n.oid=c.relnamespace AND n.nspname='public'
    WHERE has_table_privilege('authenticated', c.oid, 'MAINTAIN')
  ),
  'service_role_maintain_grants', (
    SELECT count(*)::int
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
      AND has_table_privilege('service_role', c.oid, 'MAINTAIN')
  ),
  'default_maintain_grants', (SELECT n FROM default_acl_maintain),
  'public_function_execute_count', (
    SELECT count(*)::int
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace
    CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    WHERE n.nspname IN ('public', 'private')
      AND a.grantee = 0
      AND a.privilege_type = 'EXECUTE'
  ),
  'public_function_execute_targets', (
    SELECT array_agg(n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' ORDER BY n.nspname, p.proname, pg_get_function_identity_arguments(p.oid))
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace
    CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    WHERE n.nspname IN ('public', 'private')
      AND a.grantee = 0
      AND a.privilege_type = 'EXECUTE'
  )
)::text;
`;
const aclChecks = JSON.parse(psql(["-A", "-t", "-c", aclChecksSql], undefined).trim());
assert.equal(aclChecks.target_table_count, 34, "Expected the 34 reviewed tables in the MAINTAIN remediation.");
assert.equal(aclChecks.authenticated_maintain_grants, 0, "authenticated still has MAINTAIN on a remediated table.");
assert.equal(aclChecks.service_role_maintain_grants, 0, "service_role still has MAINTAIN on a public relation.");
assert.equal(aclChecks.default_maintain_grants, 0, "MAINTAIN remains in postgres-owned default ACLs for anon/authenticated.");
assert.equal(aclChecks.public_function_execute_count, 0, "PUBLIC EXECUTE must be limited to the two explicitly approved trigger functions.");
assert.equal(aclChecks.public_function_execute_targets, null, "No PUBLIC EXECUTE grants should remain after the final canonical increment.");
console.log(JSON.stringify({ acl_remediation: "PASS", checks: aclChecks }, null, 2));

const finalSecuritySql = `
SELECT json_build_object(
  'authenticated_private_rpc_missing', (
    SELECT count(*)::int
    FROM unnest(ARRAY[
      'private.admin_approve_portal_registration(uuid,uuid)',
      'private.archive_condominium(uuid,uuid,text)',
      'private.claim_first_workspace_admin(uuid)',
      'private.close_condominium_fiscal_year(uuid,uuid)',
      'private.close_fiscal_year_and_generate_carryovers(uuid,uuid,uuid)',
      'private.compensate_fiscal_carryover(uuid,uuid,uuid,numeric,uuid,text)',
      'private.complete_portal_registration(text,text,text)',
      'private.confirm_condominium_creation_intake(uuid,uuid)',
      'private.delete_condominium(uuid,bigint,text)',
      'private.generate_fiscal_year_carryovers(uuid,uuid,uuid,uuid)',
      'private.generate_installments_from_allocations(uuid,uuid,uuid,text,date,uuid)',
      'private.generate_installments_from_allocations_schedule(uuid,uuid,uuid,text,date[],uuid,numeric[],boolean)',
      'private.list_archived_condominiums(uuid)',
      'private.register_condominium_installment_payment(uuid,uuid,uuid,date,numeric,text,text,text)',
      'private.restore_condominium(uuid,uuid)',
      'private.reverse_condominium_installment_payment(uuid,uuid,uuid,text)',
      'private.set_personal_security_code(text,boolean)',
      'private.verify_personal_security_code(text)'
    ]::text[]) f(signature)
    WHERE to_regprocedure(f.signature) IS NULL
       OR NOT has_function_privilege('authenticated',to_regprocedure(f.signature)::oid,'EXECUTE')
  ),
  'coowner_trigger', EXISTS(
    SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='condominium_members'
      AND t.tgname='trg_apply_incoming_transfer_member_metadata' AND NOT t.tgisinternal
  ),
  'coowner_trigger_invoker', (SELECT NOT prosecdef FROM pg_proc WHERE oid='private.apply_incoming_transfer_member_metadata()'::regprocedure),
  'workspace_staff_authenticated', has_function_privilege('authenticated','private.is_workspace_staff(uuid)','EXECUTE')
)::text;`;
const finalSecurity = JSON.parse(psql(["-A","-t","-c",finalSecuritySql],undefined).trim());
assert.deepEqual(finalSecurity,{authenticated_private_rpc_missing:0,coowner_trigger:true,coowner_trigger_invoker:true,workspace_staff_authenticated:false});
console.log(JSON.stringify({ final_acl_coowner_postconditions:"PASS", checks:finalSecurity },null,2));


const transferChecksSql = `
SELECT json_build_object(
  'public_wrapper_exists', to_regprocedure('public.close_condominium_member_transfer(uuid)') IS NOT NULL,
  'private_implementation_exists', to_regprocedure('private.close_condominium_member_transfer(uuid)') IS NOT NULL,
  'anon_denied_public_wrapper', NOT has_function_privilege('anon', 'public.close_condominium_member_transfer(uuid)', 'EXECUTE'),
  'authenticated_can_call_wrapper', has_function_privilege('authenticated', 'public.close_condominium_member_transfer(uuid)', 'EXECUTE'),
  'public_wrapper_is_invoker', (SELECT NOT prosecdef FROM pg_proc WHERE oid=to_regprocedure('public.close_condominium_member_transfer(uuid)')),
  'private_not_executable_by_anon', NOT has_function_privilege('anon', 'private.close_condominium_member_transfer(uuid)', 'EXECUTE'),
  'private_callable_by_authenticated_for_invoker_wrapper', has_function_privilege('authenticated', 'private.close_condominium_member_transfer(uuid)', 'EXECUTE'),
  'public_wrapper_search_path_empty', (SELECT proconfig @> ARRAY['search_path=""'] FROM pg_proc WHERE oid=to_regprocedure('public.close_condominium_member_transfer(uuid)')),
  'private_implementation_search_path_empty', (SELECT proconfig @> ARRAY['search_path=""'] FROM pg_proc WHERE oid=to_regprocedure('private.close_condominium_member_transfer(uuid)')),
  'checks_authentication', (SELECT position('AUTH_REQUIRED' in pg_get_functiondef(to_regprocedure('private.close_condominium_member_transfer(uuid)'))) > 0),
  'checks_workspace_permission', (SELECT position('can_manage_workspace_module' in pg_get_functiondef(to_regprocedure('private.close_condominium_member_transfer(uuid)'))) > 0),
  'rejects_open_financial_positions', (SELECT position('TRANSFER_FINANCIAL_POSITIONS_OPEN' in pg_get_functiondef(to_regprocedure('private.close_condominium_member_transfer(uuid)'))) > 0),
  'rejects_ownership_share_closure', (SELECT position('TRANSFER_QUOTA_NOT_CLOSABLE' in pg_get_functiondef(to_regprocedure('private.close_condominium_member_transfer(uuid)'))) > 0),
  'archives_outgoing_member', (SELECT position('position_status' in pg_get_functiondef(to_regprocedure('private.close_condominium_member_transfer(uuid)'))) > 0 AND position('active=false' in pg_get_functiondef(to_regprocedure('private.close_condominium_member_transfer(uuid)'))) > 0),
  'marks_transfer_closed', (SELECT position('financial_positions_closed' in pg_get_functiondef(to_regprocedure('private.close_condominium_member_transfer(uuid)'))) > 0 AND position('status=''Chiuso''' in pg_get_functiondef(to_regprocedure('private.close_condominium_member_transfer(uuid)'))) > 0)
)::text;
`;
const transferChecks = JSON.parse(psql(["-A", "-t", "-c", transferChecksSql], undefined).trim());
for (const [check, passed] of Object.entries(transferChecks)) {
  assert.equal(passed, true, `Transfer closure security/invariant check failed: ${check}`);
}
console.log(JSON.stringify({ transfer_closure_security_and_invariants: "PASS", checks: transferChecks }, null, 2));


// End-to-end transfer closure test on disposable PostgreSQL fixtures.
// Every fixture is inside a transaction that is rolled back at the end.
const functionalTransferSql = `
BEGIN;
SET LOCAL search_path = public, private, auth, extensions;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
INSERT INTO auth.users (id) VALUES ('11111111-1111-4111-8111-111111111111');
INSERT INTO public.profiles (id, full_name, email, role, active)
VALUES ('11111111-1111-4111-8111-111111111111', 'CI transfer admin', 'ci-transfer-admin@example.invalid', 'admin', true);
INSERT INTO public.workspaces (id, name, plan)
VALUES ('22222222-2222-4222-8222-222222222222', 'CI transfer workspace', 'professional');
INSERT INTO public.workspace_members (workspace_id, user_id, role, active, permissions)
VALUES ('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'admin', true, '{}'::jsonb);
INSERT INTO public.condominiums (id, workspace_id, name)
VALUES ('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222', 'CI transfer condominium');
INSERT INTO public.condominium_units (id, workspace_id, condominium_id, unit_code)
VALUES ('44444444-4444-4444-8444-444444444444', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', 'CI-01');
INSERT INTO public.condominium_members (id, condominium_id, name, role, active, data, unit_id)
VALUES
 ('55555555-5555-4555-8555-555555555555', '33333333-3333-4333-8333-333333333333', 'Outgoing owner', 'resident', true, '{"current_owner":true}'::jsonb, '44444444-4444-4444-8444-444444444444'),
 ('66666666-6666-4666-8666-666666666666', '33333333-3333-4333-8333-333333333333', 'Incoming owner', 'resident', true, '{"current_owner":true}'::jsonb, '44444444-4444-4444-8444-444444444444');
INSERT INTO auth.users (id) VALUES ('99999999-9999-4999-8999-999999999999');
INSERT INTO public.profiles (id, full_name, email, role, active)
VALUES ('99999999-9999-4999-8999-999999999999', 'CI unauthorized user', 'ci-outsider@example.invalid', 'admin', true);
INSERT INTO public.workspaces (id, name, plan)
VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'CI other workspace', 'professional');
INSERT INTO public.workspace_members (workspace_id, user_id, role, active, permissions)
VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '99999999-9999-4999-8999-999999999999', 'admin', true, '{}'::jsonb);
INSERT INTO public.condominium_member_transfers
 (id, workspace_id, condominium_id, unit_id, outgoing_member_id, incoming_member_id, transfer_date, status, data, created_by)
VALUES
 ('77777777-7777-4777-8777-777777777777', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444', '55555555-5555-4555-8555-555555555555', '66666666-6666-4666-8666-666666666666', DATE '2026-10-01', 'Confermato', '{}'::jsonb, '11111111-1111-4111-8111-111111111111');

-- Negative authorization tests: outsider in a different workspace and no authenticated identity.
DO $authz$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '99999999-9999-4999-8999-999999999999', true);
  BEGIN
    PERFORM public.close_condominium_member_transfer('77777777-7777-4777-8777-777777777777');
    RAISE EXCEPTION 'UNAUTHORIZED_USER_CLOSED_TRANSFER';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT IN ('FORBIDDEN') THEN RAISE; END IF;
  END;
  IF NOT EXISTS (SELECT 1 FROM public.condominium_member_transfers WHERE id='77777777-7777-4777-8777-777777777777' AND status='Confermato' AND closed_at IS NULL) THEN
    RAISE EXCEPTION 'UNAUTHORIZED_ATTEMPT_CHANGED_TRANSFER';
  END IF;

  EXECUTE 'RESET request.jwt.claim.sub';
  BEGIN
    PERFORM public.close_condominium_member_transfer('77777777-7777-4777-8777-777777777777');
    RAISE EXCEPTION 'ANONYMOUS_USER_CLOSED_TRANSFER';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT IN ('AUTH_REQUIRED') THEN RAISE; END IF;
  END;
  IF NOT EXISTS (SELECT 1 FROM public.condominium_member_transfers WHERE id='77777777-7777-4777-8777-777777777777' AND status='Confermato' AND closed_at IS NULL) THEN
    RAISE EXCEPTION 'ANONYMOUS_ATTEMPT_CHANGED_TRANSFER';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
END;
$authz$;

DO $test$
DECLARE v_ok boolean;
BEGIN
  v_ok := public.close_condominium_member_transfer('77777777-7777-4777-8777-777777777777');
  IF v_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'POSITIVE_CLOSE_RETURNED_FALSE'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.condominium_member_transfers WHERE id='77777777-7777-4777-8777-777777777777' AND status='Chiuso' AND closed_at IS NOT NULL AND closed_by='11111111-1111-4111-8111-111111111111' AND data->>'financial_positions_closed'='true') THEN RAISE EXCEPTION 'TRANSFER_NOT_CLOSED_CORRECTLY'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.condominium_members WHERE id='55555555-5555-4555-8555-555555555555' AND active=false AND data->>'position_status'='Archiviato' AND data->>'current_owner'='false') THEN RAISE EXCEPTION 'OUTGOING_OWNER_NOT_ARCHIVED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.condominium_members WHERE id='66666666-6666-4666-8666-666666666666' AND active=true) THEN RAISE EXCEPTION 'INCOMING_OWNER_NOT_RETAINED'; END IF;

  INSERT INTO public.condominium_member_transfers
   (id, workspace_id, condominium_id, unit_id, outgoing_member_id, incoming_member_id, transfer_date, status, data, created_by)
  VALUES
   ('88888888-8888-4888-8888-888888888888', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444', '66666666-6666-4666-8666-666666666666', '55555555-5555-4555-8555-555555555555', DATE '2026-10-02', 'Confermato', '{}'::jsonb, '11111111-1111-4111-8111-111111111111');
  INSERT INTO public.condominium_installments (workspace_id, condominium_id, member_id, unit_id, title, amount, paid_amount, status)
  VALUES ('22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '66666666-6666-4666-8666-666666666666', '44444444-4444-4444-8444-444444444444', 'CI unpaid installment', 100, 0, 'Da pagare');

  BEGIN
    PERFORM public.close_condominium_member_transfer('88888888-8888-4888-8888-888888888888');
    RAISE EXCEPTION 'OPEN_BALANCE_WAS_NOT_REJECTED';
  EXCEPTION WHEN OTHERS THEN
    IF position('TRANSFER_FINANCIAL_POSITIONS_OPEN' IN SQLERRM)=0 THEN RAISE; END IF;
  END;

  IF NOT EXISTS (SELECT 1 FROM public.condominium_member_transfers WHERE id='88888888-8888-4888-8888-888888888888' AND status='Confermato' AND closed_at IS NULL) THEN RAISE EXCEPTION 'FAILED_CLOSURE_DID_NOT_ROLL_BACK_TRANSFER'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.condominium_members WHERE id='66666666-6666-4666-8666-666666666666' AND active=true AND coalesce(data->>'position_status','') <> 'Archiviato') THEN RAISE EXCEPTION 'FAILED_CLOSURE_DID_NOT_ROLL_BACK_OWNER'; END IF;
END;
$test$;

-- service_role has the permission path through the SECURITY INVOKER wrapper,
-- but a backend call without a user JWT must still be rejected by auth.uid().
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.sub', '', true);
DO $service_role_auth$
BEGIN
  BEGIN
    PERFORM public.close_condominium_member_transfer('88888888-8888-4888-8888-888888888888');
    RAISE EXCEPTION 'SERVICE_ROLE_WITHOUT_USER_JWT_BYPASSED_AUTH';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'AUTH_REQUIRED' THEN RAISE; END IF;
  END;
END;
$service_role_auth$;
RESET ROLE;
DO $service_role_no_side_effect$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.condominium_member_transfers
    WHERE id='88888888-8888-4888-8888-888888888888'
      AND status='Confermato' AND closed_at IS NULL
  ) THEN
    RAISE EXCEPTION 'SERVICE_ROLE_WITHOUT_USER_JWT_CHANGED_TRANSFER';
  END IF;
END;
$service_role_no_side_effect$;
ROLLBACK;
`;
psql(["-v", "ON_ERROR_STOP=1"], functionalTransferSql);
console.log(JSON.stringify({
  transfer_functional_test: "PASS",
  assertions: [
    "unauthenticated caller is rejected with AUTH_REQUIRED and cannot mutate transfer",
    "authenticated outsider is rejected with FORBIDDEN and cannot mutate transfer",
    "authorized workspace admin closes and records closed_at/closed_by",
    "outgoing owner archived and current_owner=false",
    "incoming owner remains active",
    "open unpaid installment blocks closure",
    "failed closure leaves transfer and owner unchanged",
    "service_role without a user JWT is rejected with AUTH_REQUIRED and causes no side effect",
    "test fixtures rolled back"
  ]
}, null, 2));


// Cross-workspace RLS regression test on disposable fixtures.
// It runs as the authenticated API role and rolls back every synthetic row.
const workspaceIsolationSql = `
BEGIN;
SET LOCAL search_path = public, private, auth, extensions;
INSERT INTO auth.users (id) VALUES
 ('12121212-1212-4121-8121-121212121212'),
 ('13131313-1313-4131-8131-131313131313');
INSERT INTO public.profiles (id, full_name, email, role, active) VALUES
 ('12121212-1212-4121-8121-121212121212', 'CI Workspace A Admin', 'ci-ws-a@example.invalid', 'admin', true),
 ('13131313-1313-4131-8131-131313131313', 'CI Workspace B Admin', 'ci-ws-b@example.invalid', 'admin', true);
INSERT INTO public.workspaces (id, name, plan) VALUES
 ('14141414-1414-4141-8141-141414141414', 'CI Isolation Workspace A', 'professional'),
 ('15151515-1515-4151-8151-151515151515', 'CI Isolation Workspace B', 'professional');
INSERT INTO public.workspace_members (workspace_id, user_id, role, active, permissions) VALUES
 ('14141414-1414-4141-8141-141414141414', '12121212-1212-4121-8121-121212121212', 'admin', true, '{}'::jsonb),
 ('15151515-1515-4151-8151-151515151515', '13131313-1313-4131-8131-131313131313', 'admin', true, '{}'::jsonb);
INSERT INTO public.condominiums (id, workspace_id, name) VALUES
 ('16161616-1616-4161-8161-161616161616', '14141414-1414-4141-8141-141414141414', 'CI Isolation Condominium A'),
 ('17171717-1717-4171-8171-171717171717', '15151515-1515-4151-8151-151515151515', 'CI Isolation Condominium B');

SELECT set_config('request.jwt.claim.sub', '12121212-1212-4121-8121-121212121212', true);
SET LOCAL ROLE authenticated;
DO $rls$
DECLARE own_count integer; foreign_count integer; affected integer;
BEGIN
  SELECT count(*) INTO own_count FROM public.condominiums WHERE id='16161616-1616-4161-8161-161616161616';
  SELECT count(*) INTO foreign_count FROM public.condominiums WHERE id='17171717-1717-4171-8171-171717171717';
  IF own_count <> 1 THEN RAISE EXCEPTION 'RLS_WORKSPACE_ADMIN_CANNOT_READ_OWN_CONDOMINIUM'; END IF;
  IF foreign_count <> 0 THEN RAISE EXCEPTION 'RLS_CROSS_WORKSPACE_CONDOMINIUM_LEAK'; END IF;
  UPDATE public.condominiums SET name='CI unauthorized overwrite'
   WHERE id='17171717-1717-4171-8171-171717171717';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN RAISE EXCEPTION 'RLS_CROSS_WORKSPACE_UPDATE_NOT_BLOCKED'; END IF;
END;
$rls$;
RESET ROLE;
DO $post_rls$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.condominiums WHERE id='17171717-1717-4171-8171-171717171717' AND name='CI Isolation Condominium B') THEN
    RAISE EXCEPTION 'RLS_CROSS_WORKSPACE_UPDATE_CHANGED_FOREIGN_ROW';
  END IF;
END;
$post_rls$;
ROLLBACK;
`;
psql(["-v", "ON_ERROR_STOP=1"], workspaceIsolationSql);
console.log(JSON.stringify({
  workspace_isolation_rls_test: "PASS",
  assertions: [
    "authenticated workspace admin can read own condominium",
    "authenticated workspace admin cannot read another workspace condominium",
    "cross-workspace UPDATE affects zero rows and leaves foreign record unchanged",
    "synthetic fixtures rolled back"
  ]
}, null, 2));

// Regression: a collaborator permission key set to false must not authorize
// management. Then prove the same collaborator can manage the module when true.
const collaboratorPermissionBooleanSql = `
BEGIN;
SET LOCAL search_path = public, private, auth, extensions;
INSERT INTO auth.users (id) VALUES ('18181818-1818-4181-8181-181818181818');
INSERT INTO public.profiles (id, full_name, email, role, active)
VALUES ('18181818-1818-4181-8181-181818181818', 'CI Permission Boolean Collaborator', 'ci-permission-boolean@example.invalid', 'collaborator', true);
INSERT INTO public.workspaces (id, name, plan)
VALUES ('19191919-1919-4191-8191-191919191919', 'CI Permission Boolean Workspace', 'professional');
INSERT INTO public.workspace_members (workspace_id, user_id, role, active, permissions)
VALUES ('19191919-1919-4191-8191-191919191919', '18181818-1818-4181-8181-181818181818', 'collaborator', true, '{"condomini":false,"documenti":true}'::jsonb);

SELECT set_config('request.jwt.claim.sub', '18181818-1818-4181-8181-181818181818', true);
SET LOCAL ROLE authenticated;
DO $false_permission$
DECLARE denied boolean := false;
BEGIN
  IF private.can_manage_workspace_module('19191919-1919-4191-8191-191919191919', 'condomini') IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'FALSE_PERMISSION_VALUE_WAS_TREATED_AS_ALLOWED';
  END IF;
  IF private.can_manage_workspace_module('19191919-1919-4191-8191-191919191919', 'documenti') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'TRUE_PERMISSION_VALUE_WAS_NOT_ALLOWED';
  END IF;
  BEGIN
    INSERT INTO public.condominiums (workspace_id, name)
    VALUES ('19191919-1919-4191-8191-191919191919', 'CI must deny false collaborator permission');
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'RLS_ALLOWED_INSERT_WITH_FALSE_PERMISSION'; END IF;
END;
$false_permission$;
RESET ROLE;
UPDATE public.workspace_members
SET permissions='{"condomini":true,"documenti":true}'::jsonb
WHERE workspace_id='19191919-1919-4191-8191-191919191919'
  AND user_id='18181818-1818-4181-8181-181818181818';
SET LOCAL ROLE authenticated;
DO $true_permission$
BEGIN
  IF private.can_manage_workspace_module('19191919-1919-4191-8191-191919191919', 'condomini') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'TRUE_PERMISSION_VALUE_WAS_NOT_ALLOWED_AFTER_GRANT';
  END IF;
  INSERT INTO public.condominiums (workspace_id, name)
  VALUES ('19191919-1919-4191-8191-191919191919', 'CI allowed true collaborator permission');
END;
$true_permission$;
ROLLBACK;
`;
psql(["-v", "ON_ERROR_STOP=1"], collaboratorPermissionBooleanSql);
console.log(JSON.stringify({
  collaborator_permission_boolean_regression: "PASS",
  assertions: [
    "collaborator permission value false does not authorize condominium management",
    "false permission cannot insert a condominium through RLS",
    "true permission authorizes the intended module",
    "all synthetic rows rolled back"
  ]
}, null, 2));


// Run the condominium Storage snapshot/fence races against a separate disposable PostgreSQL 17 database.
execFileSync(process.execPath, ["scripts/test-postgres-condominium-storage-delete-fence.mjs"], {
  env: process.env,
  stdio: "inherit",
});
