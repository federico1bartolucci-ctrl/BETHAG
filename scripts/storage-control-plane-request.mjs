const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;

/**
 * Preserve the backup preflight's established HTTP-status contract: metadata
 * and Bucket Lock error responses are handled by status before their bodies
 * are parsed. Successful responses are consumed inside the shared deadline.
 */
export async function consumeSuccessfulControlPlaneJson(response) {
  if (!response || typeof response !== "object" || typeof response.ok !== "boolean") {
    throw new TypeError("Cloudflare Storage control-plane response is invalid");
  }
  if (!response.ok) {
    const body = response.body;
    if (body !== null && body !== undefined) {
      const status = Number.isInteger(response.status) ? "HTTP " + response.status : "non-2xx HTTP";
      if (typeof body.cancel !== "function") {
        const error = new Error("Cloudflare Storage control-plane " + status +
          " error body cannot be canceled safely");
        error.code = "STORAGE_CONTROL_PLANE_ERROR_BODY_CANCEL_FAILED";
        if (Number.isInteger(response.status)) error.status = response.status;
        throw error;
      }
      try {
        // Release the unread Fetch body so repeated 401/403 preflight failures
        // do not retain an undrained connection in the Node/Undici pool.
        await body.cancel();
      } catch (cause) {
        const error = new Error("Cloudflare Storage control-plane " + status +
          " error body could not be canceled safely", { cause });
        error.code = "STORAGE_CONTROL_PLANE_ERROR_BODY_CANCEL_FAILED";
        if (Number.isInteger(response.status)) error.status = response.status;
        throw error;
      }
    }
    return { response, payload: null };
  }
  return { response, payload: await response.json() };
}

function controlPlaneTimeoutError(cause) {
  const error = new Error("Cloudflare Storage control-plane request exceeded its deadline", { cause });
  error.code = "STORAGE_CONTROL_PLANE_HTTP_TIMEOUT";
  return error;
}

/**
 * Bound a Cloudflare Storage control-plane request from fetch start through
 * response-body consumption. Callers must consume JSON inside consumeResponse
 * so a server that sends headers and then stalls is still covered by the same
 * deadline. The fetch implementation is injectable for network-free tests.
 */
export async function fetchStorageControlPlaneWithTimeout(
  fetchImpl,
  input,
  init = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  consumeResponse = (response) => response,
) {
  if (typeof fetchImpl !== "function") {
    throw new TypeError("Storage control-plane request requires a fetch function");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new TypeError("Storage control-plane HTTP timeout must be an integer from 1 to 120000 milliseconds");
  }
  if (!init || typeof init !== "object" || Array.isArray(init)) {
    throw new TypeError("Storage control-plane request options must be an object");
  }
  if (typeof consumeResponse !== "function") {
    throw new TypeError("Storage control-plane response consumer must be a function");
  }

  const controller = new AbortController();
  let timedOut = false;
  let timer;
  const timeoutPromise = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      const error = controlPlaneTimeoutError();
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });

  try {
    const operationPromise = (async () => {
      const response = await fetchImpl(input, { ...init, signal: controller.signal });
      if (timedOut) throw controlPlaneTimeoutError();
      const result = await consumeResponse(response);
      if (timedOut) throw controlPlaneTimeoutError();
      return result;
    })();
    return await Promise.race([operationPromise, timeoutPromise]);
  } catch (error) {
    if (timedOut && error?.code !== "STORAGE_CONTROL_PLANE_HTTP_TIMEOUT") {
      throw controlPlaneTimeoutError(error);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
