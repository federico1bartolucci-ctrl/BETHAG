export function parseCollaboratorLegacyId(value) {
  let parsed;

  if (typeof value === "number") {
    parsed = value;
  } else if (typeof value === "string") {
    const normalized = value.trim();
    if (!/^\d+$/.test(normalized)) return null;
    parsed = Number(normalized);
  } else {
    return null;
  }

  if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
  return parsed;
}
