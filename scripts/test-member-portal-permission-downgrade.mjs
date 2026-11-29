import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
  restrictPortalPermissionsForMemberQualification(ownerPermissions, "Inquilino"),
  tenantPermissions,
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
  "restrictPortalPermissionsForMemberQualification(portalTargetResult.data[0]?.permissions,",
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

console.log("PASS member Portal permission downgrade regression: tenant grants are restricted in backend and local state; promotions do not auto-grant permissions.");
