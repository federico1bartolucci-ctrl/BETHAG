import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";

const databaseUrl = process.env.DATABASE_URL;
const migrationPath = "supabase/rebuild/proposed-forward-migrations/20261127060000_atomic_condominium_member_owner_reference_sync.sql";
const portalPermissionMigrationPath = "supabase/rebuild/proposed-forward-migrations/20261129195200_restrict_portal_permissions_on_member_qualification.sql";
const shellPath = "scripts/test-member-owner-reference-concurrency.sh";
const [migration, portalPermissionMigration, shell, packageJson] = await Promise.all([
  readFile(migrationPath, "utf8"),
  readFile(portalPermissionMigrationPath, "utf8"),
  readFile(shellPath, "utf8"),
  readFile("package.json", "utf8").then(JSON.parse),
]);

assert.match(migration, /FOR UPDATE/);
assert.match(migration, /SECURITY INVOKER/);
assert.match(migration, /ORDER BY u\.id[\s\S]*FOR UPDATE/);
assert.match(shell, /LEGACY DEFECT REPRODUCED/);
assert.match(shell, /both concurrent owners retained/);
assert.match(shell, /pg_stat_activity/);
assert.match(portalPermissionMigration, /SECURITY DEFINER/);
assert.match(portalPermissionMigration, /private\.can_manage_workspace_module\(v_workspace_id, 'condomini'\)/);
assert.match(portalPermissionMigration, /current_setting\('request\.jwt\.claim\.role', true\)/);
assert.match(portalPermissionMigration, /current_setting\('request\.jwt\.claims', true\)/);
assert.match(
  portalPermissionMigration,
  /v_legacy_role IS NOT NULL[\s\S]*v_claim_role IS NOT NULL[\s\S]*v_legacy_role <> v_claim_role/,
  "conflicting PostgREST role-claim representations must fail closed",
);
assert.match(portalPermissionMigration, /TO authenticated, service_role/);
assert.match(portalPermissionMigration, /AFTER UPDATE OF data, legacy_id, condominium_id/);
assert.match(shell, /PORTAL PERMISSION DOWNGRADE VERIFIED/);
assert.match(shell, /PORTAL_PERMISSION_SYNC_FORBIDDEN/);
assert.match(packageJson.scripts.test, /test-member-owner-reference-sync-runtime\.mjs/);

if (!databaseUrl) {
  console.log("SKIPPED: PostgreSQL 17 owner-reference concurrency execution requires the isolated CI DATABASE_URL.");
} else {
  const expectedDatabaseUrl = "postgresql://postgres:postgres@localhost:5432/bethag_clean_install_test";
  assert.equal(databaseUrl, expectedDatabaseUrl,
    "Refusing any database other than the dedicated local bethag_clean_install_test PostgreSQL 17 database.");
  assert.match(shell, /expected_database_url='postgresql:\/\/postgres:postgres@localhost:5432\/bethag_clean_install_test'/,
    "The shell entry point must independently enforce the same database allowlist.");
  assert.match(shell, /fixture IDs already exist/,
    "The shell entry point must refuse fixture collisions before installing cleanup.");
  const workspaceId = "f1000000-0000-4000-8000-000000000001";
  const condominiumId = "f1000000-0000-4000-8000-000000000002";
  const unitId = "f1000000-0000-4000-8000-000000000003";
  const memberAId = "f1000000-0000-4000-8000-000000000004";
  const memberBId = "f1000000-0000-4000-8000-000000000005";
  const unitBId = "f1000000-0000-4000-8000-000000000006";
  const userId = "f1000000-0000-4000-8000-000000000007";
  const memberCId = "f1000000-0000-4000-8000-000000000008";
  const legacyA = String(Date.now() * 10 + 1);
  const legacyB = String(Date.now() * 10 + 2);
  const legacyC = String(Date.now() * 10 + 3);
  const result = spawnSync("bash", [shellPath], {
    encoding: "utf8",
    stdio: "inherit",
    env: {
      ...process.env,
      OWNER_SYNC_TEST_WORKSPACE_ID: workspaceId,
      OWNER_SYNC_TEST_CONDOMINIUM_ID: condominiumId,
      OWNER_SYNC_TEST_UNIT_ID: unitId,
      OWNER_SYNC_TEST_MEMBER_A_ID: memberAId,
      OWNER_SYNC_TEST_MEMBER_B_ID: memberBId,
      OWNER_SYNC_TEST_MEMBER_C_ID: memberCId,
      OWNER_SYNC_TEST_UNIT_B_ID: unitBId,
      OWNER_SYNC_TEST_USER_ID: userId,
      OWNER_SYNC_TEST_LEGACY_A: legacyA,
      OWNER_SYNC_TEST_LEGACY_B: legacyB,
      OWNER_SYNC_TEST_LEGACY_C: legacyC,
    },
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, "PostgreSQL 17 member owner-reference concurrency regression failed.");
}

console.log("PASS: PostgreSQL member owner-reference concurrency regression contract.");
