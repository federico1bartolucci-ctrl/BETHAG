import { parseBethagAmountStrict } from "./parseBethagAmount.mjs";

function invalidResult(code) {
  return { ok: false, code };
}

export function parseInvoiceAmountStrict(value) {
  const parsed = parseBethagAmountStrict(value);
  if (!parsed.ok) return parsed;
  const cents = parsed.value * 100;
  if (Math.abs(cents - Math.round(cents)) > 1e-7) {
    return invalidResult("sub_cent_precision");
  }
  return parsed;
}

export function parseInvoiceAmount(value) {
  const result = parseInvoiceAmountStrict(value);
  return result.ok ? result.value : 0;
}
