export function createAccountingLoadScopeKey(workspaceId, condominiumId) {
  const workspace = typeof workspaceId === "string" ? workspaceId : "";
  const condominium = condominiumId === "all" ? "all" : String(condominiumId ?? "");
  return JSON.stringify([workspace, condominium]);
}

export async function runLatestAccountingLoad({
  guard,
  isContextCurrent,
  scopeKey,
  load,
  apply,
  setLoading,
  setError,
  setLoadedScope,
}) {
  if (
    !guard || typeof guard.begin !== "function" ||
    typeof isContextCurrent !== "function" ||
    typeof load !== "function" ||
    typeof apply !== "function" ||
    typeof setLoading !== "function" ||
    typeof setError !== "function" ||
    typeof setLoadedScope !== "function" ||
    typeof scopeKey !== "string"
  ) {
    throw new TypeError("Accounting load guard requires a complete request and state contract.");
  }

  const request = guard.begin();
  const isCurrent = () => request.isCurrent() && isContextCurrent();
  if (!isCurrent()) return { status: "stale", applied: false };

  setLoading(true);
  setError("");

  try {
    const snapshot = await load();
    if (!isCurrent()) return { status: "stale", applied: false };
    apply(snapshot);
    setLoadedScope(scopeKey);
    return { status: "applied", applied: true };
  } catch (error) {
    if (!isCurrent()) return { status: "stale", applied: false };
    setLoadedScope("");
    const message = typeof error?.message === "string" && error.message.trim()
      ? error.message.trim()
      : "Errore nel caricamento della contabilità.";
    setError(message);
    return { status: "failed", applied: false, error };
  } finally {
    if (isCurrent()) setLoading(false);
  }
}

export function applyAccountingSettingsSnapshot({
  rows,
  condominiumId,
  setSettings,
  setForm,
  year = new Date().getFullYear(),
}) {
  if (typeof setSettings !== "function" || typeof setForm !== "function") {
    throw new TypeError("Accounting settings setters are required.");
  }

  const row = Array.isArray(rows)
    ? rows.find((item) => item && item.condominium_id === condominiumId)
    : undefined;

  if (!row) {
    setSettings(null);
    setForm({
      accounting_start_date: year + "-01-01",
      accounting_end_date: year + "-12-31",
      ordinary_installment_count: 12,
      ordinary_due_dates: "",
      extraordinary_mode: "separata",
      extraordinary_allow_multi_year: true,
    });
    return { found: false, row: null };
  }

  setSettings(row);
  setForm({
    accounting_start_date: typeof row.accounting_start_date === "string" ? row.accounting_start_date : year + "-01-01",
    accounting_end_date: typeof row.accounting_end_date === "string" ? row.accounting_end_date : year + "-12-31",
    ordinary_installment_count: Number(row.ordinary_installment_count || 12),
    ordinary_due_dates: Array.isArray(row.ordinary_due_dates) ? row.ordinary_due_dates.join(", ") : "",
    extraordinary_mode: row.extraordinary_mode === "integrata" ? "integrata" : "separata",
    extraordinary_allow_multi_year: row.extraordinary_allow_multi_year !== false,
  });
  return { found: true, row };
}
