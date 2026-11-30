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

export const AI_REQUEST_BODY_MAX_BYTES = 256 * 1024;

function aiRequestBodyDeadlineError() {
  const error = new Error("AI request body exceeded the shared processing deadline");
  error.name = "TimeoutError";
  error.code = "AI_PROCESSING_DEADLINE_EXCEEDED";
  return error;
}

function aiRequestBodyTooLargeError() {
  const error = new Error("AI request body exceeded the configured byte limit");
  error.code = "AI_REQUEST_BODY_TOO_LARGE";
  return error;
}

/**
 * Read the metadata-only AI request body under the same wall-clock deadline
 * used by Supabase and OpenAI operations. The byte limit is enforced against
 * streamed bytes; Content-Length is only an early-rejection hint.
 */
export async function readAiRequestBodyWithDeadline(
  request,
  deadline,
  maxBytes = AI_REQUEST_BODY_MAX_BYTES,
) {
  if (!request || typeof request !== "object") {
    throw new TypeError("An AI request is required");
  }
  if (
    !deadline ||
    typeof deadline.remainingMs !== "function" ||
    typeof deadline.expired !== "function"
  ) {
    throw new TypeError("A started AI processing deadline is required");
  }
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > AI_REQUEST_BODY_MAX_BYTES
  ) {
    throw new TypeError("AI request body limit must be an integer from 1 to 262144 bytes");
  }

  const remaining = deadline.remainingMs();
  if (remaining === null) {
    throw new TypeError("AI processing deadline must be started before reading the request body");
  }
  if (deadline.expired() || remaining < 1) {
    return { ok: false, code: "AI_PROCESSING_DEADLINE_EXCEEDED" };
  }

  const body = request.body;
  const contentLength = request.headers?.get?.("content-length");
  if (typeof contentLength === "string" && /^\d+$/.test(contentLength.trim())) {
    const declaredBytes = Number(contentLength);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      if (body && typeof body.cancel === "function") {
        void body.cancel(aiRequestBodyTooLargeError()).catch(() => {});
      }
      return { ok: false, code: "AI_REQUEST_BODY_TOO_LARGE" };
    }
  }

  if (!body) return { ok: true, text: "" };

  const reader = body.getReader();
  const controller = new AbortController();
  let timedOut = false;
  let readFinished = false;

  const onRequestAbort = () => {
    if (!controller.signal.aborted) {
      controller.abort(
        request.signal?.reason ??
          new DOMException("AI request body read was aborted", "AbortError"),
      );
    }
  };
  if (request.signal?.aborted) onRequestAbort();
  else request.signal?.addEventListener("abort", onRequestAbort, { once: true });

  const timeoutId = setTimeout(() => {
    timedOut = true;
    if (!controller.signal.aborted) controller.abort(aiRequestBodyDeadlineError());
  }, Math.max(1, Math.ceil(remaining)));

  let onControllerAbort;
  const abortPromise = new Promise((_, reject) => {
    onControllerAbort = () => reject(
      controller.signal.reason ?? aiRequestBodyDeadlineError(),
    );
    if (controller.signal.aborted) onControllerAbort();
    else controller.signal.addEventListener("abort", onControllerAbort, { once: true });
  });

  const readPromise = (async () => {
    const chunks = [];
    let totalBytes = 0;
    while (true) {
      if (controller.signal.aborted || deadline.expired()) {
        throw aiRequestBodyDeadlineError();
      }
      const part = await reader.read();
      if (controller.signal.aborted || deadline.expired()) throw aiRequestBodyDeadlineError();
      if (part.done) break;
      const chunk = part.value instanceof Uint8Array
        ? part.value
        : new Uint8Array(part.value);
      totalBytes += chunk.byteLength;
      if (totalBytes > maxBytes) {
        void reader.cancel(aiRequestBodyTooLargeError()).catch(() => {});
        return { ok: false, code: "AI_REQUEST_BODY_TOO_LARGE" };
      }
      chunks.push(chunk);
    }

    if (controller.signal.aborted || deadline.expired()) {
      throw aiRequestBodyDeadlineError();
    }
    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, text: new TextDecoder().decode(bytes) };
  })();

  try {
    const result = await Promise.race([readPromise, abortPromise]);
    readFinished = true;
    if (deadline.expired()) {
      return { ok: false, code: "AI_PROCESSING_DEADLINE_EXCEEDED" };
    }
    return result;
  } catch (error) {
    if (
      timedOut ||
      deadline.expired() ||
      error?.code === "AI_PROCESSING_DEADLINE_EXCEEDED"
    ) {
      return { ok: false, code: "AI_PROCESSING_DEADLINE_EXCEEDED" };
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    request.signal?.removeEventListener("abort", onRequestAbort);
    if (onControllerAbort) {
      controller.signal.removeEventListener("abort", onControllerAbort);
    }
    if (!readFinished) {
      void reader.cancel(
        controller.signal.reason ?? aiRequestBodyDeadlineError(),
      ).catch(() => {});
    }
    try {
      reader.releaseLock();
    } catch {
      // A pending stream read can keep the reader locked until cancellation settles.
    }
  }
}

