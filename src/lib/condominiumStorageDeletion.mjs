function getUnconfirmedStorageRemovalPaths(data, batch) {
  if (!Array.isArray(data)) return [...batch];
  const confirmed = new Set(
    data
      .filter((item) => item && typeof item.name === "string")
      .map((item) => item.name)
  );
  return batch.filter((path) => !confirmed.has(path));
}


function readOptionalDocumentStoragePath(value, fieldName) {
  if (value === null || value === undefined) return "";
  if (typeof value !== "string") {
    throw new Error("Condominium document " + fieldName + " must be a string when present.");
  }
  return value.trim();
}

export async function collectCondominiumStoragePaths(fetchPage, pageSize = 1000) {
  if (typeof fetchPage !== "function") throw new TypeError("A document-page loader is required.");
  if (!Number.isInteger(pageSize) || pageSize < 1) throw new RangeError("Page size must be a positive integer.");

  const paths = new Set();
  let cursor = null;
  for (;;) {
    const page = await fetchPage(cursor, pageSize);
    if (!Array.isArray(page)) throw new Error("Condominium document lookup returned a malformed page.");
    if (page.length > pageSize) throw new Error("Condominium document lookup returned more rows than requested.");

    let previousId = cursor;
    for (const row of page) {
      if (typeof row?.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.id.trim())) {
        throw new Error("Condominium document lookup returned a row without a valid UUID cursor.");
      }
      const rowId = row.id.trim().toLowerCase();
      if (previousId !== null && rowId <= previousId) {
        throw new Error("Condominium document keyset cursor did not advance in strict UUID order.");
      }
      previousId = rowId;

      const filePath = readOptionalDocumentStoragePath(row?.file_path, "file_path");
      const legacyPath = readOptionalDocumentStoragePath(row?.data?.storagePath, "data.storagePath");
      if (filePath && legacyPath && filePath !== legacyPath) {
        throw new Error("Condominium document has conflicting file_path and data.storagePath values; reconcile the document before deletion.");
      }
      const effectivePath = filePath || legacyPath;
      if (effectivePath) paths.add(effectivePath);
    }

    if (page.length < pageSize) break;
    if (previousId === null || previousId === cursor) {
      throw new Error("Condominium document keyset cursor did not advance.");
    }
    cursor = previousId;
  }

  return Array.from(paths);
}
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseCondominiumStorageDeletionJob(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.databaseDeleted !== true) {
    throw new Error("Condominium deletion RPC returned an invalid committed cleanup job.");
  }
  const cleanupId = typeof value.cleanupId === "string" ? value.cleanupId.trim().toLowerCase() : "";
  const storagePathCount = value.storagePathCount;
  const cleanupStatus = value.cleanupStatus;
  if (!UUID_PATTERN.test(cleanupId) ||
      !Number.isInteger(storagePathCount) || storagePathCount < 0 ||
      !["pending", "completed"].includes(cleanupStatus) ||
      (storagePathCount === 0 && cleanupStatus !== "completed") ||
      (storagePathCount > 0 && cleanupStatus !== "pending")) {
    throw new Error("Condominium deletion RPC returned malformed durable cleanup metadata.");
  }
  return { cleanupId, storagePathCount, cleanupStatus };
}

export function parseCondominiumStorageCleanupClaim(value, workspaceId, expectedCleanupId = null) {
  const normalizedWorkspaceId = typeof workspaceId === "string" ? workspaceId.trim() : "";
  const normalizedExpectedCleanupId = expectedCleanupId === null
    ? null
    : typeof expectedCleanupId === "string" ? expectedCleanupId.trim().toLowerCase() : "";
  if (normalizedExpectedCleanupId !== null && !UUID_PATTERN.test(normalizedExpectedCleanupId)) {
    throw new TypeError("A valid expected cleanup job ID is required to validate a Storage cleanup claim.");
  }
  if (!normalizedWorkspaceId || normalizedWorkspaceId.includes("/")) {
    throw new TypeError("A valid workspace ID is required to validate a Storage cleanup claim.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Condominium Storage cleanup claim is malformed.");
  }
  if (value.claimed === false) {
    if (typeof value.pending !== "boolean") {
      throw new Error("Condominium Storage cleanup idle response is malformed.");
    }
    return { claimed: false, pending: value.pending };
  }
  const jobId = typeof value.jobId === "string" ? value.jobId.trim().toLowerCase() : "";
  const leaseToken = typeof value.leaseToken === "string" ? value.leaseToken.trim().toLowerCase() : "";
  const paths = value.paths;
  const normalizedPaths = Array.isArray(paths)
    ? paths.map((path) => typeof path === "string" ? path.trim() : "")
    : [];
  const remainingCount = value.remainingCount;
  if (value.claimed !== true || !UUID_PATTERN.test(jobId) || !UUID_PATTERN.test(leaseToken) ||
      (normalizedExpectedCleanupId !== null && jobId !== normalizedExpectedCleanupId) ||
      !Array.isArray(paths) || paths.length < 1 || paths.length > 1000 ||
      !Number.isInteger(remainingCount) || remainingCount < paths.length ||
      paths.some((path) => typeof path !== "string" || !path.trim()) ||
      new Set(normalizedPaths).size !== normalizedPaths.length ||
      normalizedPaths.some((path) => !belongsToWorkspaceStoragePath(path, normalizedWorkspaceId))) {
    throw new Error("Condominium Storage cleanup claim contains invalid job, lease, or paths.");
  }
  return { claimed: true, jobId, leaseToken, paths: normalizedPaths, remainingCount };
}

function parseCondominiumStorageCleanupAcknowledgement(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      typeof value.completed !== "boolean" ||
      !Number.isInteger(value.remainingCount) || value.remainingCount < 0 ||
      typeof value.workspacePending !== "boolean" ||
      value.completed !== (value.remainingCount === 0)) {
    throw new Error("Condominium Storage cleanup acknowledgement is malformed.");
  }
  return value;
}

function isStorageObjectNotFoundError(error) {
  const statuses = [error?.status, error?.statusCode, error?.context?.status];
  return statuses.some((status) => Number(status) === 404) ||
    error?.name === "StorageObjectNotFoundError";
}

async function confirmMissingStoragePaths(paths, inspectPath, concurrency = 8) {
  const confirmed = new Set();
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < paths.length) {
      const path = paths[nextIndex++];
      try {
        const response = await inspectPath(path);
        if (isStorageObjectNotFoundError(response?.error)) confirmed.add(path);
      } catch (error) {
        if (isStorageObjectNotFoundError(error)) confirmed.add(path);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, paths.length) }, () => worker()));
  return confirmed;
}

export async function drainCondominiumStorageCleanupOutbox({
  workspaceId,
  cleanupId = null,
  claimNext,
  removeBatch,
  inspectPath,
  acknowledgeBatch,
  maxBatches = 3,
  batchSize = 1000,
}) {
  if (typeof workspaceId !== "string" || !workspaceId.trim() || workspaceId.includes("/")) {
    throw new TypeError("A valid workspace ID is required for Storage cleanup recovery.");
  }
  if (cleanupId !== null && (typeof cleanupId !== "string" || !UUID_PATTERN.test(cleanupId))) {
    throw new TypeError("A valid cleanup job ID is required when targeting a Storage cleanup.");
  }
  if (typeof claimNext !== "function" || typeof removeBatch !== "function" ||
      typeof acknowledgeBatch !== "function") {
    throw new TypeError("Storage cleanup recovery requires claim, remove, and acknowledgement operations.");
  }
  if (!Number.isInteger(maxBatches) || maxBatches < 1 || maxBatches > 20 ||
      !Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
    throw new RangeError("Storage cleanup recovery limits are invalid.");
  }

  const summary = { pending: false, processedBatches: 0, completedJobs: 0, failedPaths: [], errorCodes: [] };
  for (let batchIndex = 0; batchIndex < maxBatches; batchIndex += 1) {
    let claim;
    try {
      claim = parseCondominiumStorageCleanupClaim(
        await claimNext({ workspaceId, cleanupId, batchSize }),
        workspaceId,
        cleanupId
      );
    } catch {
      summary.pending = true;
      summary.errorCodes.push("outbox_claim_failed");
      return summary;
    }

    if (!claim.claimed) {
      summary.pending = claim.pending;
      return summary;
    }

    let unconfirmedPaths = [];
    let errorCode = null;
    try {
      const response = await removeBatch(claim.paths);
      if (response?.error) {
        unconfirmedPaths = claim.paths;
        errorCode = "storage_remove_failed";
      } else {
        unconfirmedPaths = getUnconfirmedStorageRemovalPaths(response?.data, claim.paths);
        if (unconfirmedPaths.length) errorCode = "storage_remove_unconfirmed";
      }
    } catch {
      unconfirmedPaths = claim.paths;
      errorCode = "storage_remove_failed";
    }

    const confirmedSet = new Set(claim.paths.filter((path) => !unconfirmedPaths.includes(path)));
    if (unconfirmedPaths.length && typeof inspectPath === "function") {
      try {
        const absent = await confirmMissingStoragePaths(unconfirmedPaths, inspectPath);
        absent.forEach((path) => confirmedSet.add(path));
      } catch {
        errorCode = "storage_info_unavailable";
      }
    }
    const removedPaths = claim.paths.filter((path) => confirmedSet.has(path));
    const remainingPaths = claim.paths.filter((path) => !confirmedSet.has(path));
    if (remainingPaths.length && !errorCode) errorCode = "storage_remove_unconfirmed";

    let acknowledgement;
    try {
      acknowledgement = parseCondominiumStorageCleanupAcknowledgement(
        await acknowledgeBatch({
          jobId: claim.jobId,
          leaseToken: claim.leaseToken,
          removedPaths,
          errorCode: remainingPaths.length ? errorCode : null,
        })
      );
    } catch {
      summary.pending = true;
      summary.failedPaths.push(...claim.paths);
      summary.errorCodes.push("outbox_ack_failed");
      return summary;
    }

    summary.processedBatches += 1;
    if (remainingPaths.length) {
      summary.failedPaths.push(...remainingPaths);
      summary.errorCodes.push(errorCode || "storage_remove_unconfirmed");
    }
    if (acknowledgement.remainingCount > 0) {
      summary.pending = true;
      if (remainingPaths.length) return summary;
      if (batchIndex === maxBatches - 1) return summary;
      continue;
    }

    summary.completedJobs += 1;
    if (cleanupId !== null || !acknowledgement.workspacePending) {
      summary.pending = false;
      return summary;
    }
    if (batchIndex === maxBatches - 1) {
      summary.pending = true;
      return summary;
    }
  }
  summary.pending = true;
  return summary;
}

function belongsToWorkspaceStoragePath(path, workspaceId) {
  const prefix = workspaceId + "/";
  if (!path.startsWith(prefix)) return false;

  const segments = path.slice(prefix.length).split("/");
  return segments.length > 0 && segments.every((segment) =>
    segment.length > 0 &&
    segment !== "." &&
    segment !== ".." &&
    !segment.includes(String.fromCharCode(92))
  );
}

export async function deleteCondominiumWithStorageCleanup({
  workspaceId,
  deleteDatabase,
  storagePaths,
  removeBatch,
  batchSize = 1000,
}) {
  if (typeof deleteDatabase !== "function") throw new TypeError("A database deletion operation is required.");
  if (typeof removeBatch !== "function") throw new TypeError("A Storage cleanup operation is required.");
  if (!Array.isArray(storagePaths)) throw new TypeError("Storage paths must be an array.");
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new RangeError("Batch size must be a positive integer.");

  const normalizedWorkspaceId = typeof workspaceId === "string" ? workspaceId.trim() : "";
  if (!normalizedWorkspaceId || normalizedWorkspaceId.includes("/")) {
    throw new TypeError("A valid workspace ID is required for condominium Storage cleanup.");
  }

  const paths = Array.from(new Set(
    storagePaths.map((path) => String(path ?? "").trim()).filter(Boolean)
  ));
  const unscopedPaths = paths.filter((path) => !belongsToWorkspaceStoragePath(path, normalizedWorkspaceId));
  if (unscopedPaths.length) {
    throw new Error(
      "Condominium deletion aborted: " + unscopedPaths.length +
      " Storage path(s) do not belong to workspace " + normalizedWorkspaceId +
      ". Verify the document file_path values before retrying."
    );
  }

  // The database RPC is authoritative. Never remove files if it fails.
  // All paths are validated before the first destructive operation.
  await deleteDatabase();

  const failedStoragePaths = [];
  const storageErrors = [];

  for (let offset = 0; offset < paths.length; offset += batchSize) {
    const batch = paths.slice(offset, offset + batchSize);
    try {
      const result = await removeBatch(batch);
      if (result?.error) throw result.error;
      const unconfirmedPaths = getUnconfirmedStorageRemovalPaths(result?.data, batch);
      if (unconfirmedPaths.length) {
        failedStoragePaths.push(...unconfirmedPaths);
        storageErrors.push({
          message: "Storage cleanup did not confirm removal of every requested path.",
        });
      }
    } catch (error) {
      failedStoragePaths.push(...batch);
      storageErrors.push({
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    databaseDeleted: true,
    storageDeleted: failedStoragePaths.length === 0,
    failedStoragePaths,
    storageErrors,
  };
}
