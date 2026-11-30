export const AI_PROCESSING_DEADLINE_MS = 110_000;
export const AI_PROVIDER_REQUEST_TIMEOUT_MS = 60_000;

function processingDeadlineError() {
  const error = new Error("AI document processing exceeded its total request deadline");
  error.name = "TimeoutError";
  error.code = "AI_PROCESSING_DEADLINE_EXCEEDED";
  return error;
}

/**
 * Share one wall-clock deadline across Supabase Auth/DB/Storage fetches and
 * OpenAI upload/analysis calls. The AbortSignal timeout remains attached to
 * the Response body after fetch resolves, so a stalled body is also bounded.
 */
export function createAiProcessingDeadline(
  fetchImpl,
  maxDurationMs = AI_PROCESSING_DEADLINE_MS,
) {
  if (typeof fetchImpl !== "function") {
    throw new TypeError("A fetch implementation is required");
  }
  if (
    !Number.isSafeInteger(maxDurationMs) ||
    maxDurationMs < 1 ||
    maxDurationMs > AI_PROCESSING_DEADLINE_MS
  ) {
    throw new TypeError("AI processing deadline must be an integer from 1 to 110000 milliseconds");
  }

  let deadlineAt = null;
  const remainingMs = () => deadlineAt === null ? null : Math.max(0, deadlineAt - Date.now());
  const expired = () => deadlineAt !== null && Date.now() >= deadlineAt;

  const boundedFetch = (input, init = {}) => {
    const remaining = remainingMs();
    if (remaining === null) return fetchImpl(input, init);
    if (remaining < 1) return Promise.reject(processingDeadlineError());
    if (typeof AbortSignal.timeout !== "function") {
      return Promise.reject(new TypeError("AbortSignal.timeout is required for bounded AI processing"));
    }

    const deadlineSignal = AbortSignal.timeout(Math.max(1, Math.floor(remaining)));
    let signal = deadlineSignal;
    if (init?.signal) {
      if (typeof AbortSignal.any !== "function") {
        return Promise.reject(new TypeError("AbortSignal.any is required to preserve request cancellation"));
      }
      signal = AbortSignal.any([init.signal, deadlineSignal]);
    }
    return fetchImpl(input, { ...init, signal });
  };

  return Object.freeze({
    start() {
      if (deadlineAt !== null) throw new TypeError("AI processing deadline has already started");
      deadlineAt = Date.now() + maxDurationMs;
      return deadlineAt;
    },
    remainingMs,
    expired,
    fetch: boundedFetch,
  });
}
