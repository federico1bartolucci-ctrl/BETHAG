export const AI_PROCESSING_DEADLINE_MS = 110_000;
export const AI_PROVIDER_REQUEST_TIMEOUT_MS = 60_000;

function processingDeadlineError() {
  const error = new Error("AI document processing exceeded its total request deadline");
  error.name = "TimeoutError";
  error.code = "AI_PROCESSING_DEADLINE_EXCEEDED";
  return error;
}

function requestAbortError(signal) {
  return signal?.reason ?? new DOMException("AI request was aborted by the caller", "AbortError");
}

/**
 * Share one wall-clock deadline across Supabase Auth/DB/Storage fetches and
 * OpenAI upload/analysis calls. The original Edge Function request signal is
 * composed into every fetch, including SDK calls that do not pass init.signal.
 * The composed signal remains attached to the Response body after fetch resolves.
 *
 * The second argument accepts either the legacy numeric duration or
 * { maxDurationMs, signal }.
 */
/**
 * @param {typeof fetch} fetchImpl
 * @param {number | { maxDurationMs?: number, signal?: AbortSignal }} [options]
 */
export function createAiProcessingDeadline(
  fetchImpl,
  options = AI_PROCESSING_DEADLINE_MS,
) {
  if (typeof fetchImpl !== "function") {
    throw new TypeError("A fetch implementation is required");
  }

  const maxDurationMs = typeof options === "number"
    ? options
    : options?.maxDurationMs ?? AI_PROCESSING_DEADLINE_MS;
  const requestSignal = typeof options === "object" && options !== null
    ? options.signal ?? null
    : null;

  if (
    !Number.isSafeInteger(maxDurationMs) ||
    maxDurationMs < 1 ||
    maxDurationMs > AI_PROCESSING_DEADLINE_MS
  ) {
    throw new TypeError("AI processing deadline must be an integer from 1 to 110000 milliseconds");
  }
  if (
    requestSignal !== null &&
    (typeof requestSignal.aborted !== "boolean" ||
      typeof requestSignal.addEventListener !== "function")
  ) {
    throw new TypeError("AI request signal must be an AbortSignal");
  }

  let deadlineAt = null;
  const remainingMs = () => deadlineAt === null ? null : Math.max(0, deadlineAt - Date.now());
  const expired = () => deadlineAt !== null && Date.now() >= deadlineAt;

  const boundedFetch = (input, init = {}) => {
    const remaining = remainingMs();
    if (remaining !== null && remaining < 1) {
      return Promise.reject(processingDeadlineError());
    }

    const signals = [];
    if (requestSignal) signals.push(requestSignal);
    if (init?.signal) signals.push(init.signal);

    if (remaining !== null) {
      if (typeof AbortSignal.timeout !== "function") {
        return Promise.reject(new TypeError("AbortSignal.timeout is required for bounded AI processing"));
      }
      signals.push(AbortSignal.timeout(Math.max(1, Math.ceil(remaining))));
    }

    const uniqueSignals = [...new Set(signals)];
    const alreadyAborted = uniqueSignals.find((signal) => signal.aborted);
    if (alreadyAborted) return Promise.reject(requestAbortError(alreadyAborted));

    let signal;
    if (uniqueSignals.length === 1) {
      signal = uniqueSignals[0];
    } else if (uniqueSignals.length > 1) {
      if (typeof AbortSignal.any !== "function") {
        return Promise.reject(new TypeError("AbortSignal.any is required to preserve AI request cancellation"));
      }
      signal = AbortSignal.any(uniqueSignals);
    }

    return fetchImpl(input, signal ? { ...init, signal } : init);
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
