export function findAllocationLedgerCandidates(entries, expenseAmount) {
  if (expenseAmount === null || expenseAmount === undefined || String(expenseAmount).trim() === "") return [];
  const targetAmount = Number(expenseAmount);
  if (!Number.isFinite(targetAmount) || targetAmount <= 0) return [];
  return (Array.isArray(entries) ? entries : []).filter((entry) => {
    const amount = Number(entry?.amount);
    return entry?.direction === "Uscita" && Number.isFinite(amount) && Math.abs(amount - targetAmount) <= 0.005;
  });
}
