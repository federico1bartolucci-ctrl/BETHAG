const hasCentPrecision = (value) =>
  Number.isFinite(value) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-7;

export function validateAiAllocationProposalRows({ expenseAmount, rows }) {
  const amount = Number(expenseAmount);
  if (!Number.isFinite(amount) || amount <= 0 || !hasCentPrecision(amount)) {
    return { ok: false, code: "invalid_expense_amount" };
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    return { ok: false, code: "empty_rows" };
  }

  let total = 0;
  let totalMillesimi = 0;
  for (const row of rows) {
    if (!String(row?.unit_id ?? "").trim()) {
      return { ok: false, code: "invalid_unit_id" };
    }
    if (
      (typeof row?.millesimi === "string" && row.millesimi.trim() === "") ||
      (typeof row?.amount === "string" && row.amount.trim() === "") ||
      row?.millesimi == null ||
      row?.amount == null
    ) {
      return { ok: false, code: "missing_row_numeric_value" };
    }
    if (
      !["number", "string"].includes(typeof row.millesimi) ||
      !["number", "string"].includes(typeof row.amount)
    ) {
      return { ok: false, code: "invalid_row_numeric_type" };
    }
    const millesimi = Number(row.millesimi);
    const rowAmount = Number(row.amount);
    if (!Number.isFinite(millesimi) || millesimi < 0) {
      return { ok: false, code: "invalid_millesimi" };
    }
    if (!Number.isFinite(rowAmount) || rowAmount < 0 || !hasCentPrecision(rowAmount)) {
      return { ok: false, code: "invalid_row_amount" };
    }
    totalMillesimi += millesimi;
    total += rowAmount;
  }

  if (!Number.isFinite(totalMillesimi) || totalMillesimi <= 0) {
    return { ok: false, code: "invalid_total_millesimi" };
  }
  if (!Number.isFinite(total)) {
    return { ok: false, code: "non_finite_total" };
  }
  if (Math.abs(total - amount) > 0.005) {
    return { ok: false, code: "row_total_mismatch" };
  }
  return { ok: true, total, totalMillesimi };
}
