import { aiProviderFailure } from "./ai-provider-failure.js";

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 120_000;

function safeErrorName(error) {
  const name = error instanceof Error ? error.name : "";
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) ? name : "Error";
}

function failedResult(kind, error, failure, response = null, data = null) {
  return {
    ok: false,
    kind,
    response,
    data,
    error,
    errorName: safeErrorName(error),
    failure,
  };
}

function timeoutError(phase, timeoutMs) {
  const error = new Error("AI provider " + phase + " request exceeded its " + timeoutMs + " ms deadline");
  error.name = "TimeoutError";
  error.code = "AI_PROVIDER_TIMEOUT";
  error.timeoutMs = timeoutMs;
  return error;
}

/**
 * Call an AI provider endpoint and normalize transport, invalid-JSON, HTTP and
 * timeout failures to the phase-specific public error contract. The original
 * error and provider payload are retained only for server-side diagnostics.
 *
 * The deadline covers both fetch() and complete JSON-body consumption. An
 * optional caller AbortSignal is forwarded through an internal controller so
 * the helper can enforce its own deadline without discarding caller cancellation.
 */
export async function requestAiProviderJson(
  fetchImpl,
  input,
  init = {},
  phase,
  timeoutMs = DEFAULT_TIMEOUT_MS,
) {
  if (typeof fetchImpl !== "function") {
    throw new TypeError("A fetch implementation is required");
  }
  if (phase !== "upload" && phase !== "analysis") {
    throw new TypeError("Unsupported AI provider phase");
  }
  if (!init || typeof init !== "object" || Array.isArray(init)) {
    throw new TypeError("AI provider request options must be an object");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new TypeError("AI provider timeout must be an integer from 1 to 120000 milliseconds");
  }

  const failure = aiProviderFailure(phase);
  const externalSignal = init.signal ?? null;
  if (externalSignal && (
    typeof externalSignal.aborted !== "boolean" ||
    typeof externalSignal.addEventListener !== "function" ||
    typeof externalSignal.removeEventListener !== "function"
  )) {
    throw new TypeError("AI provider request signal must be an AbortSignal");
  }

  const controller = new AbortController();
  if (externalSignal?.aborted) {
    const reason = externalSignal.reason ?? new Error("AI provider request was aborted by its caller");
    controller.abort(reason);
    return failedResult("aborted", reason, failure);
  }

  let timedOut = false;
  let timer;
  let resolveTimeout;
  let resolveCallerAbort;
  const timeoutPromise = new Promise((resolve) => {
    resolveTimeout = resolve;
  });
  const callerAbortPromise = externalSignal
    ? new Promise((resolve) => {
      resolveCallerAbort = resolve;
    })
    : new Promise(() => {});

  const onCallerAbort = () => {
    const reason = externalSignal.reason ?? new Error("AI provider request was aborted by its caller");
    controller.abort(reason);
    resolveCallerAbort(failedResult("aborted", reason, failure));
  };

  if (externalSignal) {
    externalSignal.addEventListener("abort", onCallerAbort, { once: true });
  }

  timer = setTimeout(() => {
    timedOut = true;
    const error = timeoutError(phase, timeoutMs);
    resolveTimeout(failedResult("timeout", error, failure));
    controller.abort(error);
  }, timeoutMs);

  const requestInit = { ...init, signal: controller.signal };
  const operationPromise = (async () => {
    let response;
    try {
      response = await fetchImpl(input, requestInit);
    } catch (error) {
      return failedResult(timedOut ? "timeout" : "transport", error, failure);
    }

    let data;
    try {
      data = await response.json();
    } catch (error) {
      return failedResult(timedOut ? "timeout" : "invalid-json", error, failure, response);
    }

    if (!response.ok) {
      return {
        ok: false,
        kind: "http",
        response,
        data,
        error: null,
        failure,
      };
    }

    return {
      ok: true,
      kind: "success",
      response,
      data,
      error: null,
      failure: null,
    };
  })();

  try {
    return await Promise.race([operationPromise, timeoutPromise, callerAbortPromise]);
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onCallerAbort);
    }
  }
}
