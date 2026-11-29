/**
 * @typedef {{ ok: false, reason: "invalid-json" | "invalid-shape" } | { ok: true, body: Record<string, unknown> }} DeleteAccountRequestBodyResult
 */

/**
 * Parse the delete-account request once and reject JSON values that are not
 * object-shaped request payloads before the handler performs any side effect.
 * @param {Request} request
 * @returns {Promise<DeleteAccountRequestBodyResult>}
 */
export async function parseDeleteAccountRequestBody(request) {
  let value;
  try {
    value = await request.json();
  } catch {
    return { ok: false, reason: "invalid-json" };
  }

  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, reason: "invalid-shape" };
  }

  return { ok: true, body: /** @type {Record<string, unknown>} */ (value) };
}
