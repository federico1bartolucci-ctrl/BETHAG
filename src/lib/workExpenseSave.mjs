const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/i;
const STORAGE_PREFIX = "bethag:work-expense-pending:v1:";

function requestError(code, message, cause) {
  const error = new Error(message);
  error.code = code;
  if (cause !== undefined) error.cause = cause;
  return error;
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

export async function workExpenseFingerprint(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.getPrototypeOf(payload) !== Object.prototype) {
    throw new TypeError("Work expense payload must be a plain object.");
  }
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.subtle?.digest !== "function" || typeof TextEncoder !== "function") {
    throw requestError("WORK_EXPENSE_FINGERPRINT_UNAVAILABLE", "Impossibile verificare in sicurezza i dati della spesa in questa sessione.");
  }
  const digest = await cryptoApi.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(payload)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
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

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function storageKey(key) {
  return STORAGE_PREFIX + encodeURIComponent(key);
}

function validateStoredRequest(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      value.version !== 1 || typeof value.id !== "string" || !UUID_PATTERN.test(value.id) ||
      typeof value.fingerprint !== "string" || !FINGERPRINT_PATTERN.test(value.fingerprint) ||
      typeof value.entryDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.entryDate)) {
    throw requestError("WORK_EXPENSE_PENDING_UNREADABLE", "Esiste una spesa con esito precedente non verificabile. Verificare la Contabilità prima di riprovare.");
  }
  return value;
}

export function readPendingWorkExpenseRequest({ pending, key, storage }) {
  if (!pending || typeof pending !== "object" || Array.isArray(pending)) {
    throw new TypeError("Pending work-expense request map is required.");
  }
  if (typeof key !== "string" || !key.trim()) {
    throw requestError("WORK_EXPENSE_REQUEST_ARGUMENTS_INVALID", "Contesto della spesa incompleto.");
  }

  const inMemory = pending[key] ? validateStoredRequest(pending[key]) : null;
  const store = resolveStorage(storage);
  if (!store || typeof store.getItem !== "function" || typeof store.setItem !== "function" || typeof store.removeItem !== "function") {
    if (inMemory) return inMemory;
    throw requestError("WORK_EXPENSE_SESSION_STORAGE_UNAVAILABLE", "Il browser non consente di conservare il token della spesa. La registrazione è stata interrotta per evitare duplicazioni dopo un ricaricamento.");
  }

  let stored = null;
  let raw;
  try {
    raw = store.getItem(storageKey(key));
    if (raw !== null) {
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (error) {
        throw requestError("WORK_EXPENSE_PENDING_UNREADABLE", "Il token di una spesa precedente non è leggibile. Verificare la Contabilità prima di riprovare.", error);
      }
      stored = validateStoredRequest(parsed);
    }
  } catch (error) {
    if (error?.code === "WORK_EXPENSE_PENDING_UNREADABLE") throw error;
    throw requestError("WORK_EXPENSE_SESSION_STORAGE_UNAVAILABLE", "Impossibile leggere il token della spesa conservato nella sessione. Registrazione interrotta.", error);
  }

  if (inMemory) {
    if (stored && (stored.id !== inMemory.id || stored.fingerprint !== inMemory.fingerprint || stored.entryDate !== inMemory.entryDate)) {
      throw requestError("WORK_EXPENSE_PENDING_CONFLICT", "Il token della spesa in memoria non coincide con quello conservato nella sessione. Verificare la Contabilità.");
    }
    if (!stored) {
      try {
        store.setItem(storageKey(key), JSON.stringify(inMemory));
      } catch (error) {
        throw requestError("WORK_EXPENSE_SESSION_STORAGE_UNAVAILABLE", "Impossibile conservare il token della spesa. Registrazione interrotta.", error);
      }
    }
    return inMemory;
  }

  if (stored) {
    pending[key] = stored;
    return stored;
  }
  return null;
}

export async function getOrCreateWorkExpenseRequest({ pending, key, payload, createId, storage }) {
  if (!pending || typeof pending !== "object" || Array.isArray(pending)) throw new TypeError("Pending work-expense request map is required.");
  if (typeof key !== "string" || !key.trim()) throw requestError("WORK_EXPENSE_REQUEST_ARGUMENTS_INVALID", "Contesto della spesa incompleto.");
  if (!payload || typeof payload.entry_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(payload.entry_date)) {
    throw requestError("WORK_EXPENSE_DATE_INVALID", "Data della spesa non valida.");
  }

  const fingerprint = await workExpenseFingerprint(payload);
  const existing = readPendingWorkExpenseRequest({ pending, key, storage });
  if (existing) {
    if (existing.fingerprint !== fingerprint) {
      throw requestError("WORK_EXPENSE_PENDING_DIFFERENT_PAYLOAD", "La spesa precedente ha un esito non confermato. Ripetere gli stessi dati prima di modificarla.");
    }
    return existing;
  }

  const request = { version: 1, id: createUuid(createId), fingerprint, entryDate: payload.entry_date };
  const store = resolveStorage(storage);
  try {
    store.setItem(storageKey(key), JSON.stringify(request));
  } catch (error) {
    throw requestError("WORK_EXPENSE_SESSION_STORAGE_UNAVAILABLE", "Impossibile conservare il token della spesa. Registrazione interrotta.", error);
  }
  pending[key] = request;
  return request;
}

export function clearWorkExpenseRequest({ pending, key, id, storage }) {
  if (!pending || typeof pending !== "object" || typeof key !== "string") return false;
  const existing = pending[key];
  if (existing && existing.id !== id) return false;
  const store = resolveStorage(storage);
  if (!store || typeof store.getItem !== "function" || typeof store.removeItem !== "function") return false;
  try {
    const raw = store.getItem(storageKey(key));
    if (raw !== null) {
      const stored = validateStoredRequest(JSON.parse(raw));
      if (stored.id !== id) return false;
      store.removeItem(storageKey(key));
    }
  } catch {
    return false;
  }
  if (existing) delete pending[key];
  return true;
}

function singleRow(data) {
  if (Array.isArray(data)) return data.length === 1 ? data[0] : null;
  return data && typeof data === "object" ? data : null;
}

function matchesWorkExpense(row, payload, requestId) {
  if (!row || typeof row !== "object" || String(row.id ?? "") !== requestId) return false;
  const fields = ["workspace_id", "condominium_id", "fiscal_year_id", "entry_date", "direction",
    "category", "description", "payment_status", "due_date", "supplier_id", "unit_id",
    "member_id", "document_id", "fund_id", "expense_type", "notes"];
  for (const field of fields) {
    if (!Object.prototype.hasOwnProperty.call(payload, field)) continue;
    if ((row[field] ?? null) !== (payload[field] ?? null)) return false;
  }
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

export async function insertWorkExpenseWithOutcome({ requestId, payload, write, read, markerField = "work_expense_request_id" }) {
  if (typeof requestId !== "string" || !UUID_PATTERN.test(requestId) ||
      !payload || typeof payload !== "object" || Array.isArray(payload) || payload.id !== requestId ||
      typeof write !== "function" || typeof read !== "function" ||
      !Number.isFinite(Number(payload.amount)) || Number(payload.amount) <= 0 ||
      !payload.data || typeof markerField !== "string" || !markerField.trim() || payload.data[markerField] !== requestId) {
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
