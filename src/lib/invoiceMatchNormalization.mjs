/**
 * Normalize supplier names and invoice work references without losing digits.
 * NFD separates diacritics; the Unicode combining-mark range is removed,
 * while ASCII letters and digits are retained for stable matching.
 */
export function normalizeInvoiceMatchText(value) {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
