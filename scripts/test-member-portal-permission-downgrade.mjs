import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { restrictPortalPermissionsForMemberQualification } from "../src/lib/memberPortalPermissionPolicy.mjs";

const ownerPermissions = [
  "documenti",
  "verbali",
  "regolamento",
  "pagamenti_ordinari",
  "pagamenti_straordinari",
  "assemblee",
  "comunicazioni",
];
const tenantPermissions = ["pagamenti_ordinari", "comunicazioni", "regolamento"];

// Reproduce the previous active update payload: it changed identity/active
// fields but omitted permissions, so an owner grant survived a downgrade.
const legacyPortalRow = { permissions: [...ownerPermissions], active: true, apartment: "A1" };
Object.assign(legacyPortalRow, { active: true, apartment: "A2" });
assert.ok(legacyPortalRow.permissions.includes("documenti"));
assert.ok(legacyPortalRow.permissions.includes("pagamenti_straordinari"));
assert.ok(legacyPortalRow.permissions.includes("assemblee"));
console.log("PASS legacy member edit reproduced stale owner-only Portal permissions after tenant downgrade");

// A tenant may retain only the explicit tenant allow-list.
assert.deepEqual(
  [...restrictPortalPermissionsForMemberQualification(ownerPermissions, "Inquilino")].sort(),
  [...tenantPermissions].sort(),
);
assert.deepEqual(
  restrictPortalPermissionsForMemberQualification(
    ["documenti", "pagamenti", "pagamenti_ordinari", "comunicazioni", "unknown"],
    "Inquilino",
  ),
  ["pagamenti_ordinari", "comunicazioni"],
);

// A promotion must not silently add permissions; it preserves only the grants
// that already existed and were explicitly provisioned.
assert.deepEqual(
  restrictPortalPermissionsForMemberQualification(tenantPermissions, "Proprietario"),
  tenantPermissions,
);
assert.deepEqual(
  restrictPortalPermissionsForMemberQualification(["documenti", "assemblee"], "Proprietario"),
  ["documenti", "assemblee"],
);

// Unknown qualification or malformed stored grants fail closed.
assert.deepEqual(
  restrictPortalPermissionsForMemberQualification(ownerPermissions, "Consigliere"),
  [],
);
assert.deepEqual(restrictPortalPermissionsForMemberQualification(null, "Proprietario"), []);
assert.deepEqual(restrictPortalPermissionsForMemberQualification("documenti", "Inquilino"), []);

const [backend, mainSource, packageSource] = await Promise.all([
  readFile(new URL("../src/lib/bethagBackend.ts", import.meta.url), "utf8"),
  readFile(new URL("../src/main.tsx", import.meta.url), "utf8"),
  readFile(new URL("../package.json", import.meta.url), "utf8").then(JSON.parse),
]);

assert.match(
  backend,
  /import \{ restrictPortalPermissionsForMemberQualification \} from "\.\/memberPortalPermissionPolicy\.mjs";/,
);
const saveStart = backend.indexOf("export async function saveCondominiumMember(");
const saveEnd = backend.indexOf("export async function previewCondominiumMemberTransfer(", saveStart);
assert.ok(saveStart >= 0 && saveEnd > saveStart);
const saveSource = backend.slice(saveStart, saveEnd);
assert.ok(
  saveSource.includes('supabase.from("portal_access").select("id, permissions")'),
  "the active member-save flow must read the current persisted Portal grants",
);
const resolvePosition = saveSource.indexOf("resolveUniquePortalAccessId(portalTargetResult?.data");
const policyPosition = saveSource.indexOf(
  "const nextPortalPermissions = restrictPortalPermissionsForMemberQualification(",
);
const updatePosition = saveSource.indexOf('supabase.from("portal_access").update({');
const permissionsPosition = saveSource.indexOf("permissions: nextPortalPermissions", updatePosition);
assert.ok(resolvePosition >= 0 && policyPosition > resolvePosition, "permission policy must run only after a unique Portal row is confirmed");
assert.ok(updatePosition > policyPosition && permissionsPosition > updatePosition, "restricted grants must be included in the confirmed Portal UPDATE");

assert.match(
  mainSource,
  /import \{ restrictPortalPermissionsForMemberQualification \} from "\.\/lib\/memberPortalPermissionPolicy\.mjs";/,
);
const uiSaveStart = mainSource.indexOf("const saveCondominiumMember = async");
const uiSaveEnd = mainSource.indexOf("const editCondominiumMember =", uiSaveStart);
assert.ok(uiSaveStart >= 0 && uiSaveEnd > uiSaveStart);
const uiSave = mainSource.slice(uiSaveStart, uiSaveEnd);
assert.ok(
  uiSave.includes("permissions: restrictPortalPermissionsForMemberQualification(portalMember.permissions, persistedData.role)"),
  "local Portal state must apply the same least-privilege downgrade",
);

const command = packageSource.scripts.test;
assert.equal(
  command.split("scripts/test-member-portal-permission-downgrade.mjs").length - 1,
  1,
  "Portal permission downgrade regression must be registered exactly once in npm test",
);


const migrationPath = new URL(
  "../supabase/rebuild/proposed-forward-migrations/20261129195200_restrict_portal_permissions_on_member_qualification.sql",
  import.meta.url,
);
const migration = await readFile(migrationPath, "utf8");
assert.ok(migrationPath.pathname.includes("/proposed-forward-migrations/"));
assert.ok(!migrationPath.pathname.includes("/supabase/migrations/"));

const workspace = "10000000-0000-4000-8000-000000000001";
const otherWorkspace = "10000000-0000-4000-8000-000000000002";
const condominium = "20000000-0000-4000-8000-000000000001";
const otherCondominium = "20000000-0000-4000-8000-000000000002";
const memberOwner = "30000000-0000-4000-8000-000000000001";
const memberUnknown = "30000000-0000-4000-8000-000000000002";
const memberMalformed = "30000000-0000-4000-8000-000000000003";
const memberWithoutPortal = "30000000-0000-4000-8000-000000000004";
const memberServiceRole = "30000000-0000-4000-8000-000000000005";
const portalOwner = "40000000-0000-4000-8000-000000000001";
const portalOtherWorkspace = "40000000-0000-4000-8000-000000000002";
const portalOtherMember = "40000000-0000-4000-8000-000000000003";
const portalMalformed = "40000000-0000-4000-8000-000000000004";
const portalServiceRole = "40000000-0000-4000-8000-000000000005";
const db = new PGlite();

try {
  await db.exec([
    "DO $roles$",
    "BEGIN",
    "  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;",
    "  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;",
    "  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;",
    "END",
    "$roles$;",
    "CREATE SCHEMA auth;",
    "CREATE SCHEMA private;",
    "CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $function$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $function$;",
    "CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $function$ SELECT jsonb_build_object('role', NULLIF(current_setting('request.jwt.claim.role', true), '')) $function$;",
    "CREATE FUNCTION private.can_manage_workspace_module(target_workspace uuid, required_permission text) RETURNS boolean LANGUAGE sql STABLE AS $function$ SELECT auth.uid() IS NOT NULL AND target_workspace = NULLIF(current_setting('request.jwt.claim.workspace_id', true), '')::uuid AND required_permission = 'condomini' $function$;",
    "CREATE TABLE public.condominiums (id uuid PRIMARY KEY, workspace_id uuid NOT NULL);",
    "CREATE TABLE public.condominium_members (id uuid PRIMARY KEY, condominium_id uuid NOT NULL REFERENCES public.condominiums(id), legacy_id bigint, active boolean NOT NULL DEFAULT true, role text, user_id uuid, name text, email text, unit_id uuid, created_at timestamptz NOT NULL DEFAULT now(), data jsonb NOT NULL DEFAULT '{}'::jsonb);",
    "CREATE TABLE public.portal_access (id uuid PRIMARY KEY, workspace_id uuid NOT NULL, condominium_id uuid NOT NULL, legacy_id bigint, member_id uuid, user_id uuid, name text, email text, apartment text, active boolean NOT NULL DEFAULT true, data jsonb NOT NULL DEFAULT '{}'::jsonb, permissions jsonb);",
    "INSERT INTO public.condominiums(id, workspace_id) VALUES ('" + condominium + "','" + workspace + "'),('" + otherCondominium + "','" + otherWorkspace + "');",
    "INSERT INTO public.condominium_members(id, condominium_id, legacy_id, data) VALUES ('" + memberOwner + "','" + condominium + "',17,'{\"role\":\"Proprietario\"}'),('" + memberUnknown + "','" + condominium + "',18,'{\"role\":\"Proprietario\"}'),('" + memberMalformed + "','" + condominium + "',19,'{\"role\":\"Proprietario\"}'),('" + memberWithoutPortal + "','" + condominium + "',20,'{\"role\":\"Proprietario\"}'),('" + memberServiceRole + "','" + condominium + "',21,'{\"role\":\"Proprietario\"}');",
    "INSERT INTO public.portal_access(id, workspace_id, condominium_id, legacy_id, permissions) VALUES ('" + portalOwner + "','" + workspace + "','" + condominium + "',17,'" + JSON.stringify(ownerPermissions) + "'::jsonb),('" + portalOtherWorkspace + "','" + otherWorkspace + "','" + otherCondominium + "',17,'" + JSON.stringify(ownerPermissions) + "'::jsonb),('" + portalOtherMember + "','" + workspace + "','" + condominium + "',18,'" + JSON.stringify(ownerPermissions) + "'::jsonb),('" + portalMalformed + "','" + workspace + "','" + condominium + "',19,'{\"documenti\":true}'::jsonb),('" + portalServiceRole + "','" + workspace + "','" + condominium + "',21,'" + JSON.stringify(ownerPermissions) + "'::jsonb);",
    "GRANT USAGE ON SCHEMA public, auth, private TO authenticated, service_role;",
    "GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated, service_role;",
    "GRANT EXECUTE ON FUNCTION auth.jwt() TO authenticated, service_role;",
    "GRANT EXECUTE ON FUNCTION private.can_manage_workspace_module(uuid, text) TO authenticated;",
    "GRANT SELECT ON public.condominiums TO authenticated;",
    "GRANT SELECT, UPDATE ON public.condominium_members TO authenticated, service_role;",
    "GRANT SELECT, UPDATE ON public.portal_access TO authenticated;",
    "ALTER TABLE public.condominiums ENABLE ROW LEVEL SECURITY;",
    "ALTER TABLE public.condominium_members ENABLE ROW LEVEL SECURITY;",
    "ALTER TABLE public.portal_access ENABLE ROW LEVEL SECURITY;",
    "CREATE POLICY condominium_read ON public.condominiums FOR SELECT TO authenticated USING (true);",
    "CREATE POLICY member_read ON public.condominium_members FOR SELECT TO authenticated USING (true);",
    "CREATE POLICY member_update ON public.condominium_members FOR UPDATE TO authenticated USING (true) WITH CHECK (true);",
    "CREATE POLICY portal_read ON public.portal_access FOR SELECT TO authenticated USING (true);",
    "CREATE POLICY portal_portale_update ON public.portal_access FOR UPDATE TO authenticated USING (private.can_manage_workspace_module(workspace_id, 'portale')) WITH CHECK (private.can_manage_workspace_module(workspace_id, 'portale'));",
  ].join("\n"));
  // Model the canonical trigger chain from the baseline before applying the proposal.
  // Member updates sync portal_access.data; that fires the Portal BEFORE trigger.
  await db.exec(`
    CREATE FUNCTION private.apply_portal_member_permissions()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO 'public', 'pg_catalog'
    AS $function$
    DECLARE member_role text;
    BEGIN
      SELECT coalesce(cm.data->>'role', cm.role)
        INTO member_role
      FROM public.condominium_members cm
      WHERE cm.id = NEW.member_id AND cm.active = true;
      IF member_role IS NULL THEN
        SELECT coalesce(cm.data->>'role', cm.role)
          INTO member_role
        FROM public.condominium_members cm
        WHERE cm.condominium_id = NEW.condominium_id
          AND ((NEW.user_id IS NOT NULL AND cm.user_id = NEW.user_id)
            OR lower(trim(cm.email)) = lower(trim(NEW.email)))
          AND cm.active = true
        ORDER BY CASE WHEN NEW.user_id IS NOT NULL AND cm.user_id = NEW.user_id THEN 0 ELSE 1 END, cm.created_at
        LIMIT 1;
      END IF;
      IF member_role = 'Inquilino' THEN
        NEW.permissions := '["pagamenti_ordinari","comunicazioni","regolamento"]'::jsonb;
      ELSIF member_role = 'Proprietario' THEN
        NEW.permissions := '["documenti","verbali","regolamento","pagamenti_ordinari","pagamenti_straordinari","assemblee","comunicazioni"]'::jsonb;
      END IF;
      RETURN NEW;
    END;
    $function$;

    CREATE TRIGGER trg_portal_member_permissions
    BEFORE INSERT OR UPDATE OF email, user_id, member_id, condominium_id, data
    ON public.portal_access
    FOR EACH ROW EXECUTE FUNCTION private.apply_portal_member_permissions();

    CREATE FUNCTION private.sync_portal_after_member_change()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO ''
    AS $function$
    BEGIN
      UPDATE public.portal_access p
      SET user_id = NEW.user_id,
          name = NEW.name,
          email = coalesce(NEW.email, p.email),
          apartment = coalesce(NEW.data->>'apartment', p.apartment),
          data = coalesce(NEW.data, '{}'::jsonb)
      WHERE p.member_id = NEW.id
        AND p.active = true;
      RETURN NEW;
    END;
    $function$;

    CREATE TRIGGER trg_sync_portal_after_member_change
    AFTER UPDATE OF active, user_id, name, email, data, unit_id, condominium_id
    ON public.condominium_members
    FOR EACH ROW EXECUTE FUNCTION private.sync_portal_after_member_change();
  `);

  await db.exec(migration);
  await db.exec(`
    UPDATE public.portal_access SET member_id='${memberOwner}'::uuid, data='{"role":"Proprietario"}'::jsonb WHERE id='${portalOwner}'::uuid;
    UPDATE public.portal_access SET member_id='${memberUnknown}'::uuid, data='{"role":"Proprietario"}'::jsonb WHERE id='${portalOtherMember}'::uuid;
    UPDATE public.portal_access SET member_id='${memberMalformed}'::uuid, data='{"role":"Proprietario"}'::jsonb WHERE id='${portalMalformed}'::uuid;
    UPDATE public.portal_access SET member_id='${memberServiceRole}'::uuid, data='{"role":"Proprietario"}'::jsonb WHERE id='${portalServiceRole}'::uuid;
    UPDATE public.portal_access SET permissions='{"documenti":true}'::jsonb WHERE id='${portalMalformed}'::uuid;
  `);

  const security = await db.query(
    "SELECT prosecdef FROM pg_proc WHERE oid='private.restrict_portal_permissions_on_member_qualification()'::regprocedure",
  );
  assert.equal(security.rows[0].prosecdef, true, "the private trigger function must use a narrowly authorized SECURITY DEFINER context");
  const privileges = await db.query(
    "SELECT has_function_privilege('anon', 'private.restrict_portal_permissions_on_member_qualification()', 'EXECUTE') AS anon_execute, has_function_privilege('authenticated', 'private.restrict_portal_permissions_on_member_qualification()', 'EXECUTE') AS authenticated_execute, has_function_privilege('service_role', 'private.restrict_portal_permissions_on_member_qualification()', 'EXECUTE') AS service_role_execute",
  );
  assert.equal(privileges.rows[0].anon_execute, false);
  assert.equal(privileges.rows[0].authenticated_execute, true);
  assert.equal(privileges.rows[0].service_role_execute, true);

  async function asAuthenticated(sql, params = [], workspaceClaim = workspace) {
    await db.exec("SET ROLE authenticated");
    try {
      await db.query("SELECT set_config('request.jwt.claim.workspace_id', $1, false)", [workspaceClaim]);
      await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", ["50000000-0000-4000-8000-000000000001"]);
      return await db.query(sql, params);
    } finally {
      await db.exec("RESET ROLE");
    }
  }

  async function asServiceRole(sql, params = []) {
    await db.exec("SET ROLE service_role");
    try {
      await db.query("SELECT set_config('request.jwt.claim.role', $1, false)", ["service_role"]);
      return await db.query(sql, params);
    } finally {
      await db.exec("RESET ROLE");
    }
  }

  async function portalPermissions(id) {
    const result = await db.query("SELECT permissions FROM public.portal_access WHERE id=$1", [id]);
    return result.rows[0]?.permissions;
  }

  const triggerCount = await db.query(
    "SELECT count(*)::int AS count FROM pg_trigger WHERE tgname='restrict_portal_permissions_on_member_qualification' AND NOT tgisinternal",
  );
  assert.equal(triggerCount.rows[0].count, 1, "the proposed qualification trigger must be installed");
  const existingPortalTrigger = await db.query(
    "SELECT count(*)::int AS count FROM pg_trigger WHERE tgname='trg_portal_member_permissions' AND NOT tgisinternal",
  );
  assert.equal(existingPortalTrigger.rows[0].count, 1, "the canonical Portal permission trigger must remain installed");
  const existingMemberSyncTrigger = await db.query(
    "SELECT count(*)::int AS count FROM pg_trigger WHERE tgname='trg_sync_portal_after_member_change' AND NOT tgisinternal",
  );
  assert.equal(existingMemberSyncTrigger.rows[0].count, 1, "the canonical member-to-Portal data sync trigger must remain installed");

  const callerAuthorization = await asAuthenticated(
    "SELECT auth.uid()::text AS uid, private.can_manage_workspace_module($1::uuid, 'condomini') AS can_manage",
    [workspace],
  );
  assert.equal(callerAuthorization.rows[0].uid, "50000000-0000-4000-8000-000000000001");
  assert.equal(callerAuthorization.rows[0].can_manage, true, "the test caller must have condominium-module permission");

  // The collaborator can manage condominium members but does not have the
  // Portal module permission. Direct Portal writes must remain blocked by RLS.
  await asAuthenticated(
    "UPDATE public.portal_access SET permissions='[]'::jsonb WHERE id=$1",
    [portalOwner],
  );
  assert.deepEqual(
    [...(await portalPermissions(portalOwner))].sort(),
    [...ownerPermissions].sort(),
    "the denied direct Portal update must not alter the stored grants",
  );

  await asAuthenticated(
    "UPDATE public.condominium_members SET data=$1::jsonb WHERE id=$2",
    [JSON.stringify({ role: "Inquilino" }), memberOwner],
  );
  const updatedMember = await db.query("SELECT data FROM public.condominium_members WHERE id=$1", [memberOwner]);
  assert.equal(updatedMember.rows[0].data.role, "Inquilino", "the member qualification must be updated before checking the Portal trigger");
  assert.deepEqual(
    [...(await portalPermissions(portalOwner))].sort(),
    [...tenantPermissions].sort(),
    "owner-to-tenant downgrade must revoke documents, minutes, assemblies and extraordinary-payment grants in the same member transaction",
  );

  // The trigger itself must reject an authenticated caller without condominium
  // module permission, even if a fixture-level table policy is permissive.
  await assert.rejects(
    () => asAuthenticated(
      "UPDATE public.condominium_members SET data=$1::jsonb WHERE id=$2",
      [JSON.stringify({ role: "Inquilino" }), memberUnknown],
      otherWorkspace,
    ),
    (error) => String(error).includes("PORTAL_PERMISSION_SYNC_FORBIDDEN"),
  );
  const unauthorizedMember = await db.query("SELECT data FROM public.condominium_members WHERE id=$1", [memberUnknown]);
  assert.equal(unauthorizedMember.rows[0].data.role, "Proprietario");
  assert.deepEqual(
    [...(await portalPermissions(portalOtherMember))].sort(),
    [...ownerPermissions].sort(),
  );
  assert.deepEqual(
    [...(await portalPermissions(portalOtherWorkspace))].sort(),
    [...ownerPermissions].sort(),
    "same legacy ID in another workspace must remain untouched",
  );
  assert.deepEqual(
    [...(await portalPermissions(portalOtherMember))].sort(),
    [...ownerPermissions].sort(),
    "another member in the same condominium must remain untouched",
  );

  // A tenant-to-owner promotion does not automatically restore owner-only grants.
  await asAuthenticated(
    "UPDATE public.condominium_members SET data=$1::jsonb WHERE id=$2",
    [JSON.stringify({ role: "Proprietario" }), memberOwner],
  );
  assert.deepEqual(
    [...(await portalPermissions(portalOwner))].sort(),
    [...tenantPermissions].sort(),
  );

  // Unknown qualification and malformed stored grants both fail closed.
  await asAuthenticated(
    "UPDATE public.condominium_members SET data=$1::jsonb WHERE id=$2",
    [JSON.stringify({ role: "Consigliere" }), memberUnknown],
  );
  assert.deepEqual(await portalPermissions(portalOtherMember), []);

  await asAuthenticated(
    "UPDATE public.condominium_members SET data=$1::jsonb WHERE id=$2",
    [JSON.stringify({ role: "Inquilino" }), memberMalformed],
  );
  assert.deepEqual(await portalPermissions(portalMalformed), []);

  // A member without an existing Portal row can be updated without creating one.
  await asAuthenticated(
    "UPDATE public.condominium_members SET data=$1::jsonb WHERE id=$2",
    [JSON.stringify({ role: "Inquilino" }), memberWithoutPortal],
  );
  const missingPortal = await db.query(
    "SELECT count(*)::int AS count FROM public.portal_access WHERE workspace_id=$1 AND condominium_id=$2 AND legacy_id=20",
    [workspace, condominium],
  );
  assert.equal(missingPortal.rows[0].count, 0);

  // Trusted service-role restores may update member data without an auth.uid;
  // the trigger must still enforce the tenant allow-list.
  await asServiceRole(
    "UPDATE public.condominium_members SET data=$1::jsonb WHERE id=$2",
    [JSON.stringify({ role: "Inquilino" }), memberServiceRole],
  );
  assert.deepEqual(
    [...(await portalPermissions(portalServiceRole))].sort(),
    [...tenantPermissions].sort(),
    "trusted service-role member updates must still restrict Portal grants",
  );

  console.log("PASS PostgreSQL trigger regression: tenant downgrade atomically restricts Portal grants under authenticated RLS and trusted service-role restore; workspace/member scope, malformed data, unknown qualification and no-row cases are safe.");
} finally {
  await db.close();
}

console.log("PASS member Portal permission downgrade regression: tenant grants are restricted in backend and local state; promotions do not auto-grant permissions.");
