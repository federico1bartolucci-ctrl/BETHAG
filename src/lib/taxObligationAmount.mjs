export function taxObligationAmountInputValue(value) {
  return value == null ? "" : String(value);
}

export function parseTaxObligationAmount(value) {
  return value === "" ? null : Number(value);
}
