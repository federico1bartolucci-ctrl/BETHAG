import { cleanupTemporaryStorageFiles } from "./temporaryStorageCleanup.mjs";

export async function uploadTemporaryStorageFiles(files, { createRecord, uploadFile, removeFile }) {
  if (!Array.isArray(files) || typeof createRecord !== "function" ||
      typeof uploadFile !== "function" || typeof removeFile !== "function") {
    throw new TypeError("Contesto di caricamento Storage temporaneo non valido.");
  }

  const stored = [];
  let attemptedRecord = null;
  try {
    for (const file of files) {
      const record = createRecord(file);
      if (!record || typeof record.path !== "string" || !record.path.trim()) {
        throw new TypeError("Percorso Storage temporaneo non valido.");
      }
      attemptedRecord = record;
      const response = await uploadFile(file, record);
      const confirmedPath = response?.data?.path;
      if (response?.error || typeof confirmedPath !== "string" || confirmedPath !== record.path) {
        const uploadError = response?.error ?? new Error("Storage non ha confermato il percorso caricato.");
        throw uploadError;
      }
      stored.push(record);
      attemptedRecord = null;
    }
    return stored;
  } catch (uploadError) {
    // The upload may have committed even if its response was lost. Include the
    // currently attempted unique path in rollback, not only confirmed uploads.
    const rollbackRecords = attemptedRecord ? [...stored, attemptedRecord] : stored;
    const cleanup = await cleanupTemporaryStorageFiles(rollbackRecords.map(item => item.path), removeFile);
    if (cleanup.failures.length) {
      const warnings = cleanup.failures.map(item => ({ path: item.path, error: item.error, attempts: item.attempts }));
      const error = new Error(
        (uploadError?.message || String(uploadError)) +
        " Pulizia dei file caricati prima del fallimento non completata: " +
        warnings.map(item => item.path + " (" + item.error + ")").join("; "),
        { cause: uploadError },
      );
      error.cleanupWarnings = warnings;
      throw error;
    }
    throw uploadError;
  }
}

export function assertTemporaryStorageRemoval(response, path) {
  if (!response || !Array.isArray(response.data)) {
    throw new Error("Storage non ha restituito una conferma valida della rimozione: " + path);
  }
  const confirmed = response.data.some((item) => item && typeof item.name === "string" && item.name === path);
  if (!confirmed) {
    throw new Error("Storage non ha confermato la rimozione del percorso: " + path);
  }
  return true;
}
