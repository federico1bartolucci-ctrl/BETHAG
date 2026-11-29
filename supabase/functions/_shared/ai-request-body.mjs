/**
 * Parse an AI Edge Function request as a JSON object with a strict workspace
 * identifier and a non-empty files array. This prevents malformed JSON,
 * primitive roots and coercive workspaceId conversions from reaching Supabase
 * or OpenAI operations.
 *
 * @param {string} text
 * @returns {{ ok: true, value: { workspaceId: string, files: any[] } } | { ok: false, code: "AI_REQUEST_BODY_INVALID" | "AI_REQUEST_FIELDS_INVALID" }}
 */
export function parseAiRequestBody(text) {
  if (typeof text !== "string") {
    return { ok: false, code: "AI_REQUEST_BODY_INVALID" };
  }

  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, code: "AI_REQUEST_BODY_INVALID" };
  }

  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, code: "AI_REQUEST_BODY_INVALID" };
  }

  const workspaceId = value.workspaceId;
  const files = value.files;
  if (
    typeof workspaceId !== "string" ||
    workspaceId.length === 0 ||
    workspaceId.trim() !== workspaceId ||
    !Array.isArray(files) ||
    files.length === 0
  ) {
    return { ok: false, code: "AI_REQUEST_FIELDS_INVALID" };
  }

  return { ok: true, value: { workspaceId, files } };
}
