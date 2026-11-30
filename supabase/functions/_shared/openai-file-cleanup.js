const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 2;
export const OPENAI_TEMP_FILE_CLEANUP_MAX_RETRY_AFTER_MS = 5_000;
const DEFAULT_RATE_LIMIT_RETRY_DELAY_MS = 250;

function safeErrorName(error) {
  const name = error instanceof Error ? error.name : "";
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) ? name : "Error";
}

function timeoutError(timeoutMs) {
  const error = new Error("OpenAI temporary-file deletion exceeded its deadline");
  error.name = "TimeoutError";
  error.code = "OPENAI_TEMP_FILE_DELETE_TIMEOUT";
  error.timeoutMs = timeoutMs;
  return error;
}

/**
 * Parse an RFC-compliant Retry-After delta-seconds or HTTP-date value.
 * Invalid headers return null; very large delays saturate at MAX_SAFE_INTEGER
 * so callers can reject them without overflowing arithmetic.
 */
export function parseOpenAIRetryAfter(value, now = Date.now()) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  if (!normalized) return null;

  if (/^\d+$/.test(normalized)) {
    const seconds = Number(normalized);
    if (!Number.isSafeInteger(seconds) || seconds > Number.MAX_SAFE_INTEGER / 1000) {
      return Number.MAX_SAFE_INTEGER;
    }
    return seconds * 1000;
  }

  const timestamp = Date.parse(normalized);
  if (!Number.isFinite(timestamp)) return null;
  const delayMs = Math.max(0, timestamp - now);
  return Number.isSafeInteger(delayMs) ? delayMs : Number.MAX_SAFE_INTEGER;
}

function retryAfterMs(response) {
  try {
    return parseOpenAIRetryAfter(response?.headers?.get?.("retry-after"));
  } catch {
    return null;
  }
}

function waitForRetry(delayMs) {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

/**
 * Delete one temporary OpenAI file with bounded per-attempt deadlines and a
 * bounded Retry-After wait. A rate-limit delay beyond the cleanup budget is
 * reported rather than retried early.
 *
 * The operation is deliberately best-effort: 404 is idempotent success,
 * transient transport/408/429/5xx failures receive at most one retry, and
 * permanent 4xx failures are returned without retry. Raw transport messages
 * are never included in the returned diagnostics.
 */
export async function deleteTemporaryOpenAIFile(
  fetchImpl,
  apiKey,
  fileId,
  timeoutMs = DEFAULT_TIMEOUT_MS,
) {
  if (typeof fetchImpl !== "function") {
    throw new TypeError("A fetch implementation is required");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new TypeError("OpenAI cleanup timeout must be an integer from 1 to 30000 milliseconds");
  }
  if (!apiKey || !fileId) {
    return {
      ok: false,
      status: null,
      attempts: 0,
      kind: "configuration",
      errorCode: "OPENAI_TEMP_FILE_CLEANUP_CONFIGURATION",
      error: "Missing API key or file ID.",
    };
  }

  let lastStatus = null;
  let lastKind = null;
  let lastErrorName = null;
  let lastErrorCode = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    let resolveTimeout;
    const timeoutPromise = new Promise((resolve) => {
      resolveTimeout = resolve;
    });
    const timer = setTimeout(() => {
      const error = timeoutError(timeoutMs);
      controller.abort(error);
      resolveTimeout({ type: "timeout", error });
    }, timeoutMs);

    const operationPromise = (async () => {
      const response = await fetchImpl(
        "https://api.openai.com/v1/files/" + encodeURIComponent(fileId),
        {
          method: "DELETE",
          headers: { Authorization: "Bearer " + apiKey },
          signal: controller.signal,
        },
      );

      if (!response || typeof response.ok !== "boolean" || !Number.isInteger(response.status)) {
        throw new TypeError("OpenAI cleanup returned an invalid HTTP response");
      }

      // The response body is not needed. Start cancellation to release the
      // connection, but never let a body-cancellation promise extend cleanup.
      try {
        const cancellation = response.body?.cancel?.();
        if (cancellation && typeof cancellation.catch === "function") {
          cancellation.catch(() => {});
        }
      } catch {
        // HTTP deletion status remains authoritative.
      }

      return { type: "response", response };
    })().then(
      (value) => value,
      (error) => ({ type: "error", error }),
    );

    let result;
    try {
      result = await Promise.race([operationPromise, timeoutPromise]);
    } finally {
      clearTimeout(timer);
    }

    if (result.type === "timeout") {
      lastKind = "timeout";
      lastErrorName = "TimeoutError";
      lastErrorCode = "OPENAI_TEMP_FILE_DELETE_TIMEOUT";
      continue;
    }

    if (result.type === "error") {
      lastKind = "transport";
      lastErrorName = safeErrorName(result.error);
      lastErrorCode = "OPENAI_TEMP_FILE_DELETE_TRANSPORT";
      continue;
    }

    const response = result.response;
    lastStatus = response.status;

    if (response.ok || response.status === 404) {
      return { ok: true, status: response.status, attempts: attempt };
    }

    if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
      return {
        ok: false,
        status: response.status,
        attempts: attempt,
        kind: "http",
        errorCode: "OPENAI_TEMP_FILE_DELETE_HTTP",
        errorName: null,
        error: "Non-retryable OpenAI file deletion response.",
      };
    }

    lastKind = response.status === 429 ? "rate-limited" : "http";
    lastErrorName = null;
    lastErrorCode = "OPENAI_TEMP_FILE_DELETE_HTTP";

    if (attempt < MAX_ATTEMPTS) {
      const advertisedDelay = retryAfterMs(response);
      const delayMs = advertisedDelay ??
        (response.status === 429 ? DEFAULT_RATE_LIMIT_RETRY_DELAY_MS : 0);

      if (delayMs > OPENAI_TEMP_FILE_CLEANUP_MAX_RETRY_AFTER_MS) {
        return {
          ok: false,
          status: response.status,
          attempts: attempt,
          kind: lastKind,
          errorCode: "OPENAI_TEMP_FILE_DELETE_RETRY_AFTER_EXCEEDS_BUDGET",
          errorName: null,
          retryAfterMs: delayMs,
          error: "OpenAI requested a retry delay beyond the bounded cleanup retry budget.",
        };
      }

      if (delayMs > 0) await waitForRetry(delayMs);
    }
  }

  return {
    ok: false,
    status: lastStatus,
    attempts: MAX_ATTEMPTS,
    kind: lastKind ?? "unknown",
    errorCode: lastErrorCode ?? "OPENAI_TEMP_FILE_DELETE_FAILED",
    errorName: lastErrorName,
    error: "OpenAI temporary-file deletion failed after bounded retries.",
  };
}
