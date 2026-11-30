const KNOWN_PORTAL_PERMISSIONS = new Set([
  "documenti",
  "verbali",
  "regolamento",
  "pagamenti_ordinari",
  "pagamenti_straordinari",
  "assemblee",
  "comunicazioni",
]);

const TENANT_PORTAL_PERMISSIONS = new Set([
  "pagamenti_ordinari",
  "comunicazioni",
  "regolamento",
]);

/**
 * Keep an existing resident Portal grant within the permissions allowed by
 * the member's current condominium qualification.
 *
 * This is intentionally monotonic: changing a tenant to an owner does not
 * silently grant additional permissions. An administrator must explicitly
 * provision any new access. Unknown qualifications and malformed permission
 * payloads fail closed.
 */
export function restrictPortalPermissionsForMemberQualification(permissions, qualification) {
  if (!Array.isArray(permissions)) return [];

  const normalized = [];
  for (const permission of permissions) {
    if (typeof permission !== "string") continue;
    const value = permission.trim();
    const canonical = value === "pagamenti" ? "pagamenti_ordinari" : value;
    if (KNOWN_PORTAL_PERMISSIONS.has(canonical) && !normalized.includes(canonical)) {
      normalized.push(canonical);
    }
  }

  if (qualification === "Inquilino") {
    return normalized.filter((permission) => TENANT_PORTAL_PERMISSIONS.has(permission));
  }

  if (qualification === "Proprietario") {
    return normalized;
  }

  return [];
}
