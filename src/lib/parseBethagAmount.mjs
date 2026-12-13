function invalidResult(code) {
  return { ok: false, code };
}

export function parseBethagAmountStrict(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? { ok: true, value } : invalidResult("non_finite_number");
  }
  if (value === null || value === undefined) return invalidResult("empty");

  let raw = String(value).trim();
  if (!raw) return invalidResult("empty");

  let negativeByParentheses = false;
  if (raw.startsWith("(") || raw.endsWith(")")) {
    if (!(raw.startsWith("(") && raw.endsWith(")"))) return invalidResult("unbalanced_parentheses");
    negativeByParentheses = true;
    raw = raw.slice(1, -1).trim();
    if (!raw || /^[+-]/.test(raw)) return invalidResult("ambiguous_negative_sign");
  }

  raw = raw.replace(/\u2212/g, "-");
  const leadingCurrency = /^(?:[€$£¥]\s*|(?:EUR|USD|GBP)\s+)/i.test(raw);
  const trailingCurrency = /(?:\s*[€$£¥]|\s+(?:EUR|USD|GBP))$/i.test(raw);
  if (leadingCurrency && trailingCurrency) return invalidResult("ambiguous_currency");
  if (leadingCurrency) raw = raw.replace(/^(?:[€$£¥]\s*|(?:EUR|USD|GBP)\s+)/i, "");
  else if (trailingCurrency) raw = raw.replace(/(?:\s*[€$£¥]|\s+(?:EUR|USD|GBP))$/i, "");

  if (/[\s\u00a0\u202f]/.test(raw)) {
    const groupedSpace = /^[+-]?\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[,.]\d+)?$/;
    if (!groupedSpace.test(raw)) return invalidResult("invalid_space_grouping");
    raw = raw.replace(/[ \u00a0\u202f]/g, "");
  }

  let sign = negativeByParentheses ? -1 : 1;
  if (raw.startsWith("-") || raw.startsWith("+")) {
    if (negativeByParentheses) return invalidResult("ambiguous_negative_sign");
    if (raw[0] === "-") sign = -1;
    raw = raw.slice(1);
  }
  if (!raw || /[+-]/.test(raw)) return invalidResult("invalid_sign");
  if (!/^\d[\d.,]*$/.test(raw) && !/^[.,]\d+$/.test(raw)) return invalidResult("invalid_characters");

  let normalized;
  if (/^[.,]\d+$/.test(raw)) {
    normalized = "0." + raw.slice(1);
  } else {
    const comma = raw.lastIndexOf(",");
    const dot = raw.lastIndexOf(".");
    if (comma >= 0 && dot >= 0) {
      const decimalSeparator = comma > dot ? "," : ".";
      const decimalIndex = raw.lastIndexOf(decimalSeparator);
      const integerPart = raw.slice(0, decimalIndex);
      const fractionPart = raw.slice(decimalIndex + 1);
      const groupingPattern = decimalSeparator === ","
        ? /^\d{1,3}(?:\.\d{3})+$/
        : /^\d{1,3}(?:,\d{3})+$/;
      if (!/^\d+$/.test(integerPart) && !groupingPattern.test(integerPart)) {
        return invalidResult("invalid_thousands_grouping");
      }
      if (!/^\d+$/.test(fractionPart)) return invalidResult("invalid_fraction");
      normalized = integerPart.replace(/[.,]/g, "") + "." + fractionPart;
    } else {
      const separator = comma >= 0 ? "," : dot >= 0 ? "." : null;
      if (!separator) {
        normalized = raw;
      } else {
        const groups = raw.split(separator);
        if (groups.length > 2) {
          if (!(groups[0].length >= 1 && groups[0].length <= 3 && /^\d+$/.test(groups[0]) &&
                groups.slice(1).every(group => group.length === 3 && /^\d+$/.test(group)))) {
            return invalidResult("invalid_repeated_grouping");
          }
          normalized = groups.join("");
        } else {
          const integerPart = groups[0];
          const fractionPart = groups[1];
          if (!/^\d+$/.test(fractionPart)) return invalidResult("invalid_fraction");
          const dotThousands = separator === "." && integerPart !== "0" &&
            integerPart.length >= 1 && integerPart.length <= 3 && fractionPart.length === 3;
          if (dotThousands) normalized = integerPart + fractionPart;
          else normalized = (integerPart || "0") + "." + fractionPart;
        }
      }
    }
  }

  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return invalidResult("non_finite_result");
  return { ok: true, value: sign * parsed };
}

export function parseBethagAmount(value, fallback = Number.NaN) {
  const result = parseBethagAmountStrict(value);
  return result.ok ? result.value : fallback;
}
