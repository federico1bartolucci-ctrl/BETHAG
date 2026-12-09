export function validateMillesimalValue(raw) {
  if (typeof raw === "string" && raw.trim() === "") {
    return { ok: false, code: "missing_millesimal_value" };
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    return { ok: false, code: "invalid_millesimal_value" };
  }
  return { ok: true, value };
}
