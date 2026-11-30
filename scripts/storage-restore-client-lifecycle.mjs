function assertClient(client, label) {
  if (!client || typeof client.send !== "function" || typeof client.destroy !== "function") {
    throw new TypeError(label + " S3 client must expose send() and destroy()");
  }
}

async function destroyClient(client, label, errors) {
  if (!client) return;
  try {
    if (typeof client.destroy !== "function") {
      throw new TypeError(label + " S3 client does not expose destroy()");
    }
    await client.destroy();
  } catch (error) {
    errors.push(new Error(label + " S3 client cleanup failed", { cause: error }));
  }
}

/**
 * Own the complete lifetime of the R2 and optional recovery Supabase clients.
 * Both cleanup attempts run even when construction, restore work, or cleanup
 * itself fails. A successful restore is never returned if cleanup fails.
 */
export async function withStorageRestoreClientLifecycle({
  createR2Client,
  createSupabaseClient,
  run,
}) {
  if (typeof createR2Client !== "function") {
    throw new TypeError("Storage restore requires an R2 client factory");
  }
  if (createSupabaseClient !== undefined && typeof createSupabaseClient !== "function") {
    throw new TypeError("Storage restore Supabase client factory must be a function");
  }
  if (typeof run !== "function") {
    throw new TypeError("Storage restore requires a run callback");
  }

  let r2;
  let supabase;
  let operationFailed = false;
  let operationError;
  let result;

  try {
    r2 = createR2Client();
    assertClient(r2, "R2");
    if (createSupabaseClient) {
      supabase = createSupabaseClient();
      assertClient(supabase, "Supabase restore");
    }
    result = await run({ r2, supabase });
  } catch (error) {
    operationFailed = true;
    operationError = error;
  }

  const cleanupErrors = [];
  // Attempt both independently: one broken destroy() must not leak the other client.
  await destroyClient(supabase, "Supabase restore", cleanupErrors);
  await destroyClient(r2, "R2", cleanupErrors);

  if (cleanupErrors.length > 0) {
    const errors = operationFailed ? [operationError, ...cleanupErrors] : cleanupErrors;
    const message = operationFailed
      ? "Storage restore operation failed and one or more S3 clients could not be cleaned up"
      : "Storage restore completed but one or more S3 clients could not be cleaned up";
    throw new AggregateError(errors, message, operationFailed ? { cause: operationError } : undefined);
  }
  if (operationFailed) throw operationError;
  return result;
}


const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;

function storageRestoreTimeoutError(cause) {
  const error = new Error("Storage restore R2 jurisdiction lookup exceeded its request deadline", { cause });
  error.code = "STORAGE_RESTORE_HTTP_TIMEOUT";
  return error;
}

/**
 * Bound the Cloudflare control-plane request made before S3 clients exist.
 * A stalled jurisdiction lookup must fail closed rather than wait indefinitely
 * for an external runner timeout. The fetch implementation is injectable for
 * deterministic, network-free runtime tests.
 */
export async function fetchStorageRestoreMetadataWithTimeout(
  fetchImpl,
  input,
  init = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  consumeResponse = (response) => response,
) {
  if (typeof fetchImpl !== "function") {
    throw new TypeError("Storage restore HTTP request requires a fetch function");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new TypeError("Storage restore HTTP timeout must be an integer from 1 to 120000 milliseconds");
  }
  if (!init || typeof init !== "object" || Array.isArray(init)) {
    throw new TypeError("Storage restore HTTP request options must be an object");
  }
  if (typeof consumeResponse !== "function") {
    throw new TypeError("Storage restore response consumer must be a function");
  }

  const controller = new AbortController();
  let timedOut = false;
  let timer;
  const timeoutPromise = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      const timeoutError = storageRestoreTimeoutError();
      controller.abort(timeoutError);
      reject(timeoutError);
    }, timeoutMs);
  });

  try {
    const operationPromise = (async () => {
      const response = await fetchImpl(input, { ...init, signal: controller.signal });
      if (timedOut) throw storageRestoreTimeoutError();
      const result = await consumeResponse(response);
      if (timedOut) throw storageRestoreTimeoutError();
      return result;
    })();
    return await Promise.race([operationPromise, timeoutPromise]);
  } catch (error) {
    if (timedOut && error?.code !== "STORAGE_RESTORE_HTTP_TIMEOUT") {
      throw storageRestoreTimeoutError(error);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
