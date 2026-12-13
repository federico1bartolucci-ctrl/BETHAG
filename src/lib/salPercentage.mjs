export function requireValidSalPercentage(value) {
  if (
    (typeof value !== "number" && typeof value !== "string") ||
    (typeof value === "string" && value.trim() === "")
  ) {
    throw new Error("La percentuale del SAL deve essere compresa tra 0 e 100.");
  }
  const percentage = Number(value);
  if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
    throw new Error("La percentuale del SAL deve essere compresa tra 0 e 100.");
  }
  return percentage;
}
