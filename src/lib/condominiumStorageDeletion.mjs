import { getUnconfirmedStorageRemovalPaths } from "./documentStorageUpload.js";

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
export function parseCondominiumStorageDeletionSnapshot(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      value.databaseDeleted !== true || !Array.isArray(value.storagePaths)) {
    throw new Error("Condominium deletion RPC returned an invalid committed Storage snapshot.");
  }
  const paths = [];
  for (const path of value.storagePaths) {
    if (typeof path !== "string" || !path.trim()) {
      throw new Error("Condominium deletion RPC returned a malformed Storage path.");
    }
    paths.push(path.trim());
  }
  return paths;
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
