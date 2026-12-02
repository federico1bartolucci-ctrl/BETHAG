export const AI_DOCUMENT_MAX_FILES = 20;
export const AI_DOCUMENT_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const AI_DOCUMENT_MAX_TOTAL_BYTES = 100 * 1024 * 1024;

export function validateAiDocumentRequestFiles(files, workspaceId) {
  if (!Array.isArray(files) || files.length === 0) {
    return {
      allowed: false,
      status: 400,
      code: "AI_DOCUMENTS_REQUIRED",
      message: "Seleziona almeno un documento da analizzare.",
    };
  }

  if (files.length > AI_DOCUMENT_MAX_FILES) {
    return {
      allowed: false,
      status: 413,
      code: "AI_DOCUMENT_COUNT_LIMIT",
      message: `Puoi analizzare al massimo ${AI_DOCUMENT_MAX_FILES} documenti per richiesta.`,
    };
  }

  if (
    typeof workspaceId !== "string" ||
    workspaceId.length === 0 ||
    workspaceId.trim() !== workspaceId
  ) {
    return {
      allowed: false,
      status: 400,
      code: "AI_DOCUMENT_WORKSPACE_INVALID",
      message: "Workspace non valido per l'analisi dei documenti.",
    };
  }

  const workspacePrefix = workspaceId + "/";
  const seenStoragePaths = new Set();
  for (const file of files) {
    if (!file || typeof file !== "object" || Array.isArray(file)) {
      return {
        allowed: false,
        status: 400,
        code: "AI_DOCUMENT_FILE_INVALID",
        message: "Ogni documento deve essere un oggetto valido.",
      };
    }

    const storagePath = file.storagePath;
    if (typeof storagePath !== "string" || storagePath.trim().length === 0) {
      return {
        allowed: false,
        status: 400,
        code: "AI_DOCUMENT_STORAGE_PATH_INVALID",
        message: "Ogni documento deve indicare un percorso Storage valido.",
      };
    }

    if (!storagePath.startsWith(workspacePrefix) || storagePath.length === workspacePrefix.length) {
      return {
        allowed: false,
        status: 400,
        code: "AI_DOCUMENT_STORAGE_PATH_OUT_OF_SCOPE",
        message: "Ogni documento deve appartenere al workspace selezionato.",
      };
    }

    if (seenStoragePaths.has(storagePath)) {
      return {
        allowed: false,
        status: 400,
        code: "AI_DOCUMENT_DUPLICATE_STORAGE_PATH",
        message: "Lo stesso documento non può essere incluso più volte nella stessa analisi.",
      };
    }
    seenStoragePaths.add(storagePath);
  }

  return { allowed: true, status: 200, code: "AI_DOCUMENT_BATCH_ALLOWED" };
}

export function addAiDocumentBlobSize(currentTotalBytes, fileBytes) {
  if (
    !Number.isSafeInteger(currentTotalBytes) ||
    currentTotalBytes < 0 ||
    !Number.isSafeInteger(fileBytes) ||
    fileBytes <= 0
  ) {
    return {
      allowed: false,
      status: 400,
      code: "AI_DOCUMENT_SIZE_INVALID",
      message: "La dimensione di un documento non è valida.",
    };
  }

  if (fileBytes > AI_DOCUMENT_MAX_FILE_BYTES) {
    return {
      allowed: false,
      status: 413,
      code: "AI_DOCUMENT_FILE_TOO_LARGE",
      message: "Ogni documento destinato all'analisi AI deve essere inferiore o uguale a 50 MB.",
    };
  }

  const nextTotalBytes = currentTotalBytes + fileBytes;
  if (nextTotalBytes > AI_DOCUMENT_MAX_TOTAL_BYTES) {
    return {
      allowed: false,
      status: 413,
      code: "AI_DOCUMENT_BATCH_TOO_LARGE",
      message: "La dimensione complessiva dei documenti per una singola analisi AI non può superare 100 MB.",
    };
  }

  return { allowed: true, totalBytes: nextTotalBytes };
}


function normalizeStorageObjectEtag(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.slice(0, 2).toLowerCase() === "w/") return null;

  const hasOpeningQuote = trimmed.startsWith('"');
  const hasClosingQuote = trimmed.endsWith('"');
  if (hasOpeningQuote !== hasClosingQuote) return null;

  const normalized = hasOpeningQuote ? trimmed.slice(1, -1) : trimmed;
  // RFC 9110 entity-tag opaque values allow %x21, %x23-7E and obs-text only.
  // Reject controls, SP, DEL, embedded DQUOTE and non-byte Unicode before using
  // the value as an If-Match validator.
  if (!normalized || /[^\\x21\\x23-\\x7e\\x80-\\xff]/.test(normalized)) return null;
  return normalized;
}

/**
 * Preflight the authoritative Storage object size before downloading it, then
 * stream the signed object through a hard byte cap. This prevents an oversized
 * object from being fully materialized as a Blob before the AI size limits run.
 */
/**
 * @returns {Promise<
 *   | { allowed: true, blob: Blob, totalBytes: number }
 *   | { allowed: false, status: number, code: string, message: string }
 * >}
 */
export async function downloadAiDocumentWithByteLimit(
  storageBucket,
  fetchImpl,
  storagePath,
  currentTotalBytes,
  signal,
) {
  if (
    !storageBucket ||
    typeof storageBucket.info !== "function" ||
    typeof storageBucket.createSignedUrl !== "function" ||
    typeof fetchImpl !== "function"
  ) {
    throw new TypeError("A Supabase Storage bucket and fetch implementation are required");
  }

  if (!Number.isSafeInteger(currentTotalBytes) || currentTotalBytes < 0) {
    return {
      allowed: false,
      status: 400,
      code: "AI_DOCUMENT_SIZE_INVALID",
      message: "La dimensione complessiva dei documenti non è valida.",
    };
  }

  const remainingTotalBytes = AI_DOCUMENT_MAX_TOTAL_BYTES - currentTotalBytes;
  if (remainingTotalBytes < 1) {
    return {
      allowed: false,
      status: 413,
      code: "AI_DOCUMENT_BATCH_TOO_LARGE",
      message: "La dimensione complessiva dei documenti per una singola analisi AI non può superare 100 MB.",
    };
  }

  let infoResult;
  try {
    infoResult = await storageBucket.info(storagePath);
  } catch {
    return {
      allowed: false,
      status: 502,
      code: "AI_DOCUMENT_STORAGE_METADATA_UNAVAILABLE",
      message: "Impossibile verificare la dimensione del documento memorizzato.",
    };
  }

  if (infoResult?.error || !infoResult?.data) {
    return {
      allowed: false,
      status: 502,
      code: "AI_DOCUMENT_STORAGE_METADATA_UNAVAILABLE",
      message: "Impossibile verificare la dimensione del documento memorizzato.",
    };
  }

  // Size alone cannot distinguish a same-size object replacement between
  // info() and the later signed-URL GET. Require the authoritative ETag.
  const expectedEtag = normalizeStorageObjectEtag(
    infoResult.data.etag ?? infoResult.data.eTag,
  );
  if (!expectedEtag) {
    return {
      allowed: false,
      status: 502,
      code: "AI_DOCUMENT_STORAGE_IDENTITY_UNAVAILABLE",
      message: "Impossibile verificare l'identità del documento memorizzato.",
    };
  }

  const metadataSize = infoResult.data.size;
  const metadataCheck = addAiDocumentBlobSize(currentTotalBytes, metadataSize);
  if (!metadataCheck.allowed) {
    if (metadataCheck.code === "AI_DOCUMENT_SIZE_INVALID") {
      return {
        allowed: false,
        status: 502,
        code: "AI_DOCUMENT_STORAGE_METADATA_INVALID",
        message: "La dimensione restituita da Storage non è valida.",
      };
    }
    return {
      allowed: false,
      status: metadataCheck.status ?? 413,
      code: metadataCheck.code ?? "AI_DOCUMENT_SIZE_INVALID",
      message: metadataCheck.message ?? "La dimensione del documento non è valida.",
    };
  }

  let signedUrlResult;
  try {
    signedUrlResult = await storageBucket.createSignedUrl(storagePath, 60);
  } catch {
    return {
      allowed: false,
      status: 502,
      code: "AI_DOCUMENT_STORAGE_SIGNED_URL_FAILED",
      message: "Impossibile preparare il download del documento memorizzato.",
    };
  }

  const signedUrl = signedUrlResult?.data?.signedUrl;
  if (signedUrlResult?.error || typeof signedUrl !== "string" || signedUrl.length === 0) {
    return {
      allowed: false,
      status: 502,
      code: "AI_DOCUMENT_STORAGE_SIGNED_URL_FAILED",
      message: "Impossibile preparare il download del documento memorizzato.",
    };
  }

  let response;
  try {
    response = await fetchImpl(signedUrl, {
      method: "GET",
      ...(signal ? { signal } : {}),
    });
  } catch {
    return {
      allowed: false,
      status: 502,
      code: "AI_DOCUMENT_STORAGE_DOWNLOAD_FAILED",
      message: "Impossibile leggere il documento memorizzato.",
    };
  }

  const cancelResponseBody = (reason) => {
    try {
      const cancellation = response?.body?.cancel(reason);
      if (cancellation && typeof cancellation.catch === "function") {
        void cancellation.catch(() => {});
      }
    } catch {
      // The response may already be consumed or cancelled.
    }
  };

  if (!response || !response.ok) {
    cancelResponseBody();
    return {
      allowed: false,
      status: 502,
      code: "AI_DOCUMENT_STORAGE_DOWNLOAD_FAILED",
      message: "Impossibile leggere il documento memorizzato.",
    };
  }

  // A signed URL is not an atomic snapshot with the preceding info() call.
  // Compare the response ETag before reading any bytes or creating a Blob.
  const actualEtag = normalizeStorageObjectEtag(response.headers?.get?.("etag"));
  if (!actualEtag) {
    cancelResponseBody();
    return {
      allowed: false,
      status: 502,
      code: "AI_DOCUMENT_STORAGE_IDENTITY_UNAVAILABLE",
      message: "Impossibile verificare l'identità del documento scaricato.",
    };
  }
  if (actualEtag !== expectedEtag) {
    cancelResponseBody();
    return {
      allowed: false,
      status: 409,
      code: "AI_DOCUMENT_STORAGE_OBJECT_CHANGED",
      message: "Il documento è cambiato durante la preparazione dell'analisi. Riprova.",
    };
  }

  const reader = response.body?.getReader?.();
  if (!reader) {
    cancelResponseBody();
    return {
      allowed: false,
      status: 502,
      code: "AI_DOCUMENT_STORAGE_DOWNLOAD_FAILED",
      message: "Il documento memorizzato non ha un flusso di lettura valido.",
    };
  }

  const chunks = [];
  let actualBytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      const chunk = part.value instanceof Uint8Array
        ? part.value
        : new Uint8Array(part.value);
      actualBytes += chunk.byteLength;

      if (actualBytes > AI_DOCUMENT_MAX_FILE_BYTES) {
        void reader.cancel().catch(() => {});
        return {
          allowed: false,
          status: 413,
          code: "AI_DOCUMENT_FILE_TOO_LARGE",
          message: "Ogni documento destinato all'analisi AI deve essere inferiore o uguale a 50 MB.",
        };
      }
      if (currentTotalBytes + actualBytes > AI_DOCUMENT_MAX_TOTAL_BYTES) {
        void reader.cancel().catch(() => {});
        return {
          allowed: false,
          status: 413,
          code: "AI_DOCUMENT_BATCH_TOO_LARGE",
          message: "La dimensione complessiva dei documenti per una singola analisi AI non può superare 100 MB.",
        };
      }
      chunks.push(chunk);
    }
  } catch {
    void reader.cancel().catch(() => {});
    return {
      allowed: false,
      status: 502,
      code: "AI_DOCUMENT_STORAGE_DOWNLOAD_FAILED",
      message: "Il download del documento memorizzato è stato interrotto.",
    };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The stream may still be settling after cancellation.
    }
  }

  if (actualBytes !== metadataSize) {
    return {
      allowed: false,
      status: 409,
      code: "AI_DOCUMENT_STORAGE_OBJECT_CHANGED",
      message: "Il documento è cambiato durante la preparazione dell'analisi. Riprova.",
    };
  }

  const actualSizeCheck = addAiDocumentBlobSize(currentTotalBytes, actualBytes);
  if (!actualSizeCheck.allowed) {
    return {
      allowed: false,
      status: actualSizeCheck.status ?? 413,
      code: actualSizeCheck.code ?? "AI_DOCUMENT_SIZE_INVALID",
      message: actualSizeCheck.message ?? "La dimensione del documento non è valida.",
    };
  }

  const contentType = response.headers?.get?.("content-type") ??
    infoResult.data.contentType ??
    "application/octet-stream";
  const blob = new Blob(chunks, { type: contentType });

  return {
    allowed: true,
    blob,
    totalBytes: actualSizeCheck.totalBytes,
  };
}
