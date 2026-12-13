export function taxObligationAmountInputValue(value) {
  return value == null ? "" : String(value);
}

export function parseTaxObligationAmount(value) {
  if (value == null || (typeof value === "string" && value.trim() === "")) {
    return null;
  }
  return Number(value);
}
