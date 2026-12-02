const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requestError(code, message, cause) {
  const error = new Error(message);
  error.code = code;
  if (cause !== undefined) error.cause = cause;
  return error;
}

const PENDING_STORAGE_PREFIX = "bethag:work-expense-pending:v1:";

function pendingStorageKey(key) {
  return PENDING_STORAGE_PREFIX + encodeURIComponent(key);
}

function isValidPendingRequest(value) {
  return !!value && value.version === 1 &&
    typeof value.id === "string" && UUID_PATTERN.test(value.id) &&
    typeof value.fingerprint === "string" &&
    typeof value.entryDate === "string" && /^\\d{4}-\\d{2}-\\d{2}$/.test(value.entryDate);
}

function samePendingRequest(left, right) {
  return isValidPendingRequest(left) && isValidPendingRequest(right) &&
    left.id === right.id && left.fingerprint === right.fingerprint &&
    left.entryDate === right.entryDate && left.version === right.version;
}

function readStoredPendingRequest(storage, key) {
  if (!storage) return null;
  let raw;
  try {
    raw = storage.getItem(pendingStorageKey(key));
  } catch (error) {
    throw requestError("WORK_EXPENSE_PENDING_STORAGE_UNAVAILABLE",
      "Impossibile verificare il tentativo di spesa salvato nella sessione. Nessuna nuova registrazione è stata inviata.", error);
  }
  if (raw === null || raw === undefined) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw requestError("WORK_EXPENSE_PENDING_UNREADABLE",
      "Il tentativo di spesa salvato nella sessione non è leggibile. Verificare la Contabilità prima di riprovare.", error);
  }
  if (!isValidPendingRequest(parsed)) {
    throw requestError("WORK_EXPENSE_PENDING_UNREADABLE",
      "Il tentativo di spesa salvato nella sessione non è valido. Verificare la Contabilità prima di riprovare.");
  }
  return parsed;
}

function writeStoredPendingRequest(storage, key, request) {
  if (!storage) return;
  const serialized = JSON.stringify(request);
  try {
    storage.setItem(pendingStorageKey(key), serialized);
    if (storage.getItem(pendingStorageKey(key)) !== serialized) {
      throw new Error("La verifica del token di sessione non coincide.");
    }
  } catch (error) {
    throw requestError("WORK_EXPENSE_PENDING_STORAGE_FAILED",
      "Impossibile conservare in modo sicuro il tentativo di spesa. Nessuna nuova registrazione è stata inviata.", error);
  }
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalize(value[key])]));
  }
  return value;
}

function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

export function workExpenseFingerprint(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.getPrototypeOf(payload) !== Object.prototype) {
    throw new TypeError("Work expense payload must be a plain object.");
  }
  return canonicalJson(payload);
}

function createUuid(createId) {
  const factory = createId || (() => {
    if (typeof globalThis.crypto?.randomUUID !== "function") {
      throw requestError("WORK_EXPENSE_REQUEST_ID_UNAVAILABLE", "Impossibile generare l'identificativo della spesa.");
    }
    return globalThis.crypto.randomUUID();
  });
  const value = factory();
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw requestError("WORK_EXPENSE_REQUEST_ID_INVALID", "Identificativo della spesa non valido.");
  }
  return value;
}

export function getOrCreateWorkExpenseRequest({ pending, key, payload, createId, storage }) {
  if (!pending || typeof pending !== "object" || Array.isArray(pending)) throw new TypeError("Pending work-expense request map is required.");
  if (typeof key !== "string" || !key.trim()) throw requestError("WORK_EXPENSE_REQUEST_ARGUMENTS_INVALID", "Contesto della spesa incompleto.");
  if (!payload || typeof payload.entry_date !== "string" || !/^\\d{4}-\\d{2}-\\d{2}$/.test(payload.entry_date)) {
    throw requestError("WORK_EXPENSE_DATE_INVALID", "Data della spesa non valida.");
  }

  const fingerprint = workExpenseFingerprint(payload);
  const memoryExisting = pending[key];
  const storedExisting = readStoredPendingRequest(storage, key);
  if (memoryExisting && storedExisting && !samePendingRequest(memoryExisting, storedExisting)) {
    throw requestError("WORK_EXPENSE_PENDING_CONFLICT",
      "Il tentativo di spesa in memoria non coincide con quello conservato nella sessione. Verificare la Contabilità prima di riprovare.");
  }

  const existing = memoryExisting || storedExisting;
  if (existing) {
    if (!isValidPendingRequest(existing)) {
      throw requestError("WORK_EXPENSE_PENDING_UNREADABLE",
        "Esiste una spesa con esito precedente non verificabile. Verificare la Contabilità prima di riprovare.");
    }
    if (existing.fingerprint !== fingerprint) {
      throw requestError("WORK_EXPENSE_PENDING_DIFFERENT_PAYLOAD",
        "La spesa precedente ha un esito non confermato. Ripetere gli stessi dati prima di modificarla.");
    }
    if (storage && !storedExisting) writeStoredPendingRequest(storage, key, existing);
    pending[key] = existing;
    return existing;
  }

  const request = { version: 1, id: createUuid(createId), fingerprint, entryDate: payload.entry_date };
  writeStoredPendingRequest(storage, key, request);
  pending[key] = request;
  return request;
}

export function clearWorkExpenseRequest({ pending, key, id, storage }) {
  if (!pending || typeof pending !== "object" || typeof key !== "string") return false;
  let storedExisting;
  try {
    storedExisting = readStoredPendingRequest(storage, key);
  } catch {
    return false;
  }
  const memoryExisting = pending[key];
  if (memoryExisting && storedExisting && !samePendingRequest(memoryExisting, storedExisting)) return false;
  const existing = memoryExisting || storedExisting;
  if (!existing) return true;
  if (existing.id !== id) return false;
  if (storage) {
    try {
      storage.removeItem(pendingStorageKey(key));
      if (storage.getItem(pendingStorageKey(key)) !== null) return false;
    } catch {
      return false;
    }
  }
  if (memoryExisting?.id === id) delete pending[key];
  return true;
}

function singleRow(data) {
  if (Array.isArray(data)) return data.length === 1 ? data[0] : null;
  return data && typeof data === "object" ? data : null;
}

function matchesWorkExpense(row, payload, requestId) {
  if (!row || typeof row !== "object" || String(row.id ?? "") !== requestId) return false;
  const fields = ["workspace_id", "condominium_id", "fiscal_year_id", "entry_date", "direction",
    "category", "description", "payment_status", "due_date", "supplier_id", "notes"];
  for (const field of fields) if ((row[field] ?? null) !== (payload[field] ?? null)) return false;
  if (!Number.isFinite(Number(row.amount)) || Number(row.amount) !== Number(payload.amount)) return false;
  return canonicalJson(row.data ?? {}) === canonicalJson(payload.data ?? {});
}

function isDefinitiveWorkExpenseRejection(error) {
  if (!error || typeof error !== "object") return false;
  const code = typeof error.code === "string" ? error.code : "";
  if (code === "23505" || code === "PGRST116" || code.startsWith("08")) return false;
  if (["22", "23", "28", "40", "42"].includes(code.slice(0, 2))) return true;
  const status = Number(error.status);
  return Number.isInteger(status) && status >= 400 && status < 500 && ![408, 409, 425, 429, 499].includes(status);
}

export async function insertWorkExpenseWithOutcome({ requestId, payload, write, read }) {
  if (typeof requestId !== "string" || !UUID_PATTERN.test(requestId) ||
      !payload || typeof payload !== "object" || Array.isArray(payload) || payload.id !== requestId ||
      typeof write !== "function" || typeof read !== "function" ||
      !Number.isFinite(Number(payload.amount)) || Number(payload.amount) <= 0 ||
      !payload.data || payload.data.work_expense_request_id !== requestId) {
    throw requestError("WORK_EXPENSE_WRITE_ARGUMENTS_INVALID", "Dati insufficienti o non validi per registrare la spesa.");
  }

  let response = null;
  let writeError = null;
  try {
    response = await write();
    writeError = response?.error || null;
  } catch (error) {
    writeError = error;
  }

  const returned = singleRow(response?.data);
  if (!writeError && returned && matchesWorkExpense(returned, payload, requestId)) {
    return { status: "persisted", reconciled: false };
  }

  let readResponse;
  try {
    readResponse = await read();
  } catch (error) {
    return { status: "unknown", error: writeError, reconciliationError: error };
  }
  if (readResponse?.error) return { status: "unknown", error: writeError, reconciliationError: readResponse.error };

  const existing = singleRow(readResponse?.data);
  if (existing) {
    if (matchesWorkExpense(existing, payload, requestId)) return { status: "persisted", reconciled: true };
    return { status: "conflict", error: requestError("WORK_EXPENSE_ID_CONFLICT", "L'identificativo della spesa è già associato a dati diversi.") };
  }
  if (isDefinitiveWorkExpenseRejection(writeError)) return { status: "rejected", error: writeError };
  return { status: "unknown", error: writeError };
}
