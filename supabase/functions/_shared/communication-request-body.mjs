/**
 * Parse an untrusted request body as a JSON object.
 * Invalid JSON, empty bodies, null, arrays and JSON primitives are rejected
 * so callers can return HTTP 400 before any database or provider side effect.
 *
 * @param {string} text
 * @returns {{ ok: true, value: Record<string, unknown> } | { ok: false }}
 */
export function parseCommunicationRequestBody(text) {
  if (typeof text !== "string") return { ok: false };

  try {
    const value = JSON.parse(text);
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false };
    }
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
}
