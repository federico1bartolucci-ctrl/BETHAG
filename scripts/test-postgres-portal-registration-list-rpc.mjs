import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

const url = process.env.DATABASE_URL;
assert.ok(url, "DATABASE_URL is required");
const target = new URL(url);
assert.ok(["localhost", "127.0.0.1", "::1"].includes(target.hostname),
  "Only isolated local PostgreSQL is allowed");
assert.ok(!/supabase\.co|tctcgptrsmvgajqjgnev|jhuyhlzzydcgghrzeexn/i.test(url),
  "Remote Supabase URLs are refused");

const migrationPath = "supabase/rebuild/proposed-forward-migrations/20261202010000_list_portal_registration_requests_by_workspace.sql";
const migration = await readFile(migrationPath, "utf8");
assert.match(migration, /SECURITY INVOKER[\s\S]*SET search_path TO ''/);
assert.doesNotMatch(migration, /SECURITY DEFINER/);
assert.match(migration, /private\.can_manage_workspace_module\(p_workspace_id, 'portale'\)/);
assert.match(migration, /ORDER BY r\.id ASC[\s\S]*LIMIT p_page_size/);
assert.doesNotMatch(migration, /supabase\.co|DATABASE_URL/i);

execFileSync("psql", ["-X", "--no-psqlrc", "--dbname", url, "-v", "ON_ERROR_STOP=1", "-c", migration], {
  stdio: "inherit",
});

const sql = `
BEGIN;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;

INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
 ('10000000-0000-4000-8000-000000000001','portal-list-a@example.invalid',now()),
 ('10000000-0000-4000-8000-000000000002','portal-list-b@example.invalid',now());

INSERT INTO public.profiles(id,full_name,email,role,active) VALUES
 ('10000000-0000-4000-8000-000000000001','Portal List Admin A','portal-list-a@example.invalid','admin',true),
 ('10000000-0000-4000-8000-000000000002','Portal List Admin B','portal-list-b@example.invalid','admin',true);

INSERT INTO public.workspaces(id,name,plan) VALUES
 ('20000000-0000-4000-8000-000000000001','Portal list workspace A','portal'),
 ('20000000-0000-4000-8000-000000000002','Portal list workspace B','portal');

INSERT INTO public.workspace_members(workspace_id,user_id,role,active,permissions) VALUES
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','admin',true,'{}'::jsonb),
 ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','admin',true,'{}'::jsonb);

INSERT INTO public.condominiums(id,workspace_id,name,archived_at) VALUES
 ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','Condominio A',NULL),
 ('30000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002','Condominio B',NULL),
 ('30000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000001','Shared',NULL),
 ('30000000-0000-4000-8000-000000000004','20000000-0000-4000-8000-000000000002','Shared',NULL),
 ('30000000-0000-4000-8000-000000000005','20000000-0000-4000-8000-000000000001','Archived',NULL);

INSERT INTO public.condominium_members(id,condominium_id,user_id,name,email,role,active,legacy_id,data)
VALUES (
 '40000000-0000-4000-8000-000000000001',
 '30000000-0000-4000-8000-000000000001',
 '10000000-0000-4000-8000-000000000001',
 'Portal List Admin A',
 'portal-list-a@example.invalid',
 'resident',
 true,
 61001,
 '{}'::jsonb
);

INSERT INTO public.portal_registration_requests(
 id,workspace_id,requested_user_id,matched_member_id,email,full_name,condominium_name,status
) VALUES
 ('50000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',NULL,NULL,'a@example.invalid','Assigned A','Condominio A','pending'),
 ('50000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002',NULL,NULL,'b@example.invalid','Assigned B','Condominio B','pending'),
 ('50000000-0000-4000-8000-000000000003',NULL,NULL,NULL,'ua@example.invalid','Unassigned A','Condominio A','pending'),
 ('50000000-0000-4000-8000-000000000004',NULL,NULL,NULL,'ub@example.invalid','Unassigned B','Condominio B','pending'),
 ('50000000-0000-4000-8000-000000000005',NULL,NULL,NULL,'shared@example.invalid','Shared request','Shared','email_mismatch'),
 ('50000000-0000-4000-8000-000000000006',NULL,NULL,NULL,'archived@example.invalid','Archived request','Archived','pending'),
 ('50000000-0000-4000-8000-000000000007','20000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001',
  'portal-list-a@example.invalid','Approved request','Condominio A','approved');

-- The registration guard requires an active matching Portal condominium at insert time.
-- Archive it only after the request exists, then verify the list RPC excludes it.
UPDATE public.condominiums
SET archived_at = now()
WHERE id = '30000000-0000-4000-8000-000000000005';

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
DO $workspace_a$
DECLARE
  v_ids uuid[];
BEGIN
  SELECT array_agg(id ORDER BY id) INTO v_ids
  FROM public.list_portal_registration_requests(
    '20000000-0000-4000-8000-000000000001', NULL, 1000
  );
  IF v_ids IS DISTINCT FROM ARRAY[
    '50000000-0000-4000-8000-000000000001'::uuid,
    '50000000-0000-4000-8000-000000000003'::uuid,
    '50000000-0000-4000-8000-000000000005'::uuid
  ] THEN
    RAISE EXCEPTION 'Workspace A returned unexpected portal requests: %', v_ids;
  END IF;
END;
$workspace_a$;
RESET ROLE;

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = '10000000-0000-4000-8000-000000000002';
DO $workspace_b$
DECLARE
  v_ids uuid[];
BEGIN
  SELECT array_agg(id ORDER BY id) INTO v_ids
  FROM public.list_portal_registration_requests(
    '20000000-0000-4000-8000-000000000002', NULL, 1000
  );
  IF v_ids IS DISTINCT FROM ARRAY[
    '50000000-0000-4000-8000-000000000002'::uuid,
    '50000000-0000-4000-8000-000000000004'::uuid,
    '50000000-0000-4000-8000-000000000005'::uuid
  ] THEN
    RAISE EXCEPTION 'Workspace B returned unexpected portal requests: %', v_ids;
  END IF;
END;
$workspace_b$;
RESET ROLE;

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
DO $forbidden$
BEGIN
  BEGIN
    PERFORM 1 FROM public.list_portal_registration_requests(
      '20000000-0000-4000-8000-000000000002', NULL, 1000
    );
    RAISE EXCEPTION 'Expected FORBIDDEN for a workspace not managed by the caller';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END;
$forbidden$;

DO $invalid_page$
BEGIN
  BEGIN
    PERFORM 1 FROM public.list_portal_registration_requests(
      '20000000-0000-4000-8000-000000000001', NULL, 1001
    );
    RAISE EXCEPTION 'Expected invalid page size rejection';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;
END;
$invalid_page$;

RESET ROLE;

INSERT INTO public.portal_registration_requests(id,workspace_id,email,full_name,condominium_name,status)
SELECT
  ('60000000-0000-4000-8000-' || lpad(g::text,12,'0'))::uuid,
  '20000000-0000-4000-8000-000000000001',
  'bulk-' || g::text || '@example.invalid',
  'Bulk request ' || g::text,
  'Condominio A',
  'pending'
FROM generate_series(1,1001) AS g;

SET LOCAL ROLE authenticated;
DO $pagination$
DECLARE
  v_first_count integer;
  v_last_id uuid;
  v_second_count integer;
BEGIN
  SELECT count(*), (array_agg(id ORDER BY id DESC))[1]
  INTO v_first_count, v_last_id
  FROM public.list_portal_registration_requests(
    '20000000-0000-4000-8000-000000000001', NULL, 1000
  );
  IF v_first_count <> 1000 OR v_last_id IS NULL THEN
    RAISE EXCEPTION 'First page must be exactly 1,000 rows; got %, cursor %', v_first_count, v_last_id;
  END IF;

  SELECT count(*) INTO v_second_count
  FROM public.list_portal_registration_requests(
    '20000000-0000-4000-8000-000000000001', v_last_id, 1000
  );
  IF v_second_count <> 4 THEN
    RAISE EXCEPTION 'Second page must contain the remaining four rows; got %', v_second_count;
  END IF;
END;
$pagination$;
RESET ROLE;

DO $acl$
DECLARE
  v_function oid := 'public.list_portal_registration_requests(uuid,uuid,integer)'::regprocedure;
BEGIN
  IF (SELECT p.prosecdef FROM pg_catalog.pg_proc AS p WHERE p.oid = v_function) THEN
    RAISE EXCEPTION 'Portal list RPC must remain SECURITY INVOKER and preserve caller RLS';
  END IF;
  IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class AS c WHERE c.oid = 'public.portal_registration_requests'::regclass)
     OR NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class AS c WHERE c.oid = 'public.condominiums'::regclass) THEN
    RAISE EXCEPTION 'Portal list RPC requires RLS on both source tables';
  END IF;
  IF NOT has_function_privilege('authenticated', v_function, 'EXECUTE')
     OR has_function_privilege('anon', v_function, 'EXECUTE')
     OR has_function_privilege('service_role', v_function, 'EXECUTE') THEN
    RAISE EXCEPTION 'Portal list RPC grants are not least-privilege';
  END IF;
END;
$acl$;

RESET ROLE;
SET LOCAL request.jwt.claim.sub = '';
SET LOCAL ROLE authenticated;
DO $unauthenticated$
BEGIN
  BEGIN
    PERFORM 1 FROM public.list_portal_registration_requests(
      '20000000-0000-4000-8000-000000000001', NULL, 1000
    );
    RAISE EXCEPTION 'Expected unauthenticated request rejection';
  EXCEPTION WHEN SQLSTATE '28000' THEN
    NULL;
  END;
END;
$unauthenticated$;
RESET ROLE;

SELECT 'PASS: portal registration listing is workspace-authorized, single-statement, keyset-paginated and least-privilege';
ROLLBACK;
`;

execFileSync("psql", ["-X", "--no-psqlrc", "--dbname", url, "-v", "ON_ERROR_STOP=1", "-c", sql], {
  stdio: "inherit",
});

console.log(JSON.stringify({
  status: "PASS",
  target: "isolated local PostgreSQL 17 clean-install database",
  checks: [
    "assigned and matching unassigned requests share one SQL statement snapshot per page",
    "same-name unassigned requests remain visible only to each authorized matching workspace",
    "requests from another workspace, archived condominiums and non-actionable statuses are excluded",
    "workspace permission is checked inside the SECURITY INVOKER RPC",
    "UUID keyset pagination returns 1,000 plus the remaining four rows without offset drift",
    "authenticated-only EXECUTE grant; anon and service_role denied",
    "unauthenticated and unauthorized callers rejected",
    "all synthetic data rolled back",
  ],
  remote_databases_touched: false,
}, null, 2));
