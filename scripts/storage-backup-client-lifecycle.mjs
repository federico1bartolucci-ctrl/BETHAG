export async function withStorageBackupClientLifecycle({ source, createDestination, run }) {
  if (!source || typeof source.destroy !== "function") {
    throw new TypeError("Storage backup requires a source S3 client with destroy()");
  }

  let destination;
  let operationFailed = false;
  let operationError;

  try {
    if (typeof createDestination !== "function") {
      throw new TypeError("Storage backup requires a destination S3 client factory");
    }
    if (typeof run !== "function") {
      throw new TypeError("Storage backup requires an operation callback");
    }

    destination = createDestination();
    if (!destination || typeof destination.destroy !== "function") {
      throw new TypeError("Storage backup destination client must expose destroy()");
    }

    return await run({ source, destination });
  } catch (error) {
    operationFailed = true;
    operationError = error;
    throw error;
  } finally {
    const cleanupErrors = [];
    for (const [name, client] of [["destination", destination], ["source", source]]) {
      if (!client) continue;
      try {
        client.destroy();
      } catch (error) {
        cleanupErrors.push({ name, error });
      }
    }

    if (cleanupErrors.length > 0) {
      if (operationFailed) {
        if (operationError && (typeof operationError === "object" || typeof operationError === "function")) {
          try {
            Object.defineProperty(operationError, "storageBackupCleanupErrors", {
              configurable: true,
              value: cleanupErrors,
            });
          } catch {
            // Preserve the original operation error even when it cannot be annotated.
          }
        }
      } else {
        throw new AggregateError(
          cleanupErrors.map((item) => item.error),
          "Failed to destroy Storage backup S3 clients",
        );
      }
    }
  }
}
