export async function uploadTemporaryStorageFiles(files, { createRecord, uploadFile, removeFile }) {
  if (!Array.isArray(files) || typeof createRecord !== "function" ||
      typeof uploadFile !== "function" || typeof removeFile !== "function") {
    throw new TypeError("Contesto di caricamento Storage temporaneo non valido.");
  }

  const stored = [];
  try {
    for (const file of files) {
      const record = createRecord(file);
      if (!record || typeof record.path !== "string" || !record.path.trim()) {
        throw new TypeError("Percorso Storage temporaneo non valido.");
      }
      await uploadFile(file, record);
      stored.push(record);
    }
    return stored;
  } catch (uploadError) {
    const cleanup = await cleanupTemporaryStorageFiles(stored.map(item => item.path), removeFile);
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
