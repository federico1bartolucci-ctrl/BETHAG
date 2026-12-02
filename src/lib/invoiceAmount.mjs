function invalidResult(code) {
  return { ok: false, code };
}

export function parseInvoiceAmountStrict(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? { ok: true, value } : invalidResult("non_finite_number");
  }

  const raw = String(value ?? "").trim();
  if (!raw) return invalidResult("empty");

  let amountText = raw;
  const leadingCurrency = /^[€$£¥]\s*/.test(amountText) || /^EUR\s+/i.test(amountText);
  const trailingCurrency = /\s*[€$£¥]$/.test(amountText) || /\s+EUR$/i.test(amountText);
  if (leadingCurrency && trailingCurrency) return invalidResult("ambiguous_currency");
  if (leadingCurrency) amountText = amountText.replace(/^(?:[€$£¥]\s*|EUR\s+)/i, "");
  else if (trailingCurrency) amountText = amountText.replace(/(?:\s*[€$£¥]|\s+EUR)$/i, "");
  if (/[€$£¥\s]/.test(amountText)) return invalidResult("embedded_currency_or_whitespace");

  const italianGrouped = /^-?[1-9]\d{0,2}(?:\.\d{3})+(?:,\d{1,2})?$/;
  const usGrouped = /^-?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d{1,2})?$/;
  const decimalComma = /^-?\d+(?:,\d{1,2})$/;
  const decimalDot = /^-?\d+(?:\.\d{1,2})$/;
  const integer = /^-?\d+$/;
  let normalized = amountText;
  if (italianGrouped.test(amountText)) normalized = amountText.replace(/\./g, "").replace(",", ".");
  else if (usGrouped.test(amountText)) normalized = amountText.replace(/,/g, "");
  else if (decimalComma.test(amountText)) normalized = amountText.replace(",", ".");
  else if (decimalDot.test(amountText) || integer.test(amountText)) normalized = amountText;
  else return invalidResult("invalid_format");

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? { ok: true, value: parsed } : invalidResult("non_finite_result");
}

export function parseInvoiceAmount(value) {
  const result = parseInvoiceAmountStrict(value);
  return result.ok ? result.value : 0;
}
