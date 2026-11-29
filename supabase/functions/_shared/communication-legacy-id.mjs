/**
 * Parse a communication legacy ID without JavaScript's coercive Number()
 * conversions. JSON booleans, arrays and objects must never select a message.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
export function parseCommunicationLegacyId(value) {
  let parsed;

  if (typeof value === "number") {
    parsed = value;
  } else if (typeof value === "string") {
    const normalized = value.trim();
    if (!/^\d+$/.test(normalized)) return null;
    parsed = Number(normalized);
  } else {
    return null;
  }

  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}
