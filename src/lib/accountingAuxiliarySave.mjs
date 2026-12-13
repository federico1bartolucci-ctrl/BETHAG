const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TABLES = new Set(["condominium_funds", "condominium_tax_obligations", "condominium_legal_cases"]);
const PREFIX = "bethag:accounting-auxiliary-pending:v1:";

function fail(code, message, cause) {
  const error = new Error(message);
  error.code = code;
  if (cause !== undefined) error.cause = cause;
  return error;
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
const json = value => JSON.stringify(canonical(value));
async function digest(payload) {
  if (!globalThis.crypto?.subtle?.digest || typeof TextEncoder !== "function") {
    throw fail("ACCOUNTING_AUXILIARY_FINGERPRINT_UNAVAILABLE", "Impossibile verificare i dati del salvataggio.");
  }
  const bytes = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(json(payload)));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
}
function storeOrThrow(storage) {
  let store = storage;
  if (store === undefined) {
    try { store = globalThis.sessionStorage; } catch { store = null; }
  }
  if (!store || !["getItem", "setItem", "removeItem"].every(k => typeof store[k] === "function")) {
    throw fail("ACCOUNTING_AUXILIARY_STORAGE_UNAVAILABLE", "Impossibile conservare il token del salvataggio. Operazione interrotta per evitare duplicazioni.");
  }
  return store;
}
function storageKey(key) { return PREFIX + encodeURIComponent(key); }
function validateRequest(value) {
  if (!value || value.version !== 1 || typeof value.id !== "string" || !UUID.test(value.id) ||
      typeof value.fingerprint !== "string" || !/^[a-f0-9]{64}$/i.test(value.fingerprint)) {
    throw fail("ACCOUNTING_AUXILIARY_PENDING_INVALID", "Il precedente tentativo di salvataggio non è verificabile. Controllare i dati prima di riprovare.");
  }
  return value;
}
export async function getOrCreateAccountingAuxiliaryRequest({ pending, key, payload, storage, createId }) {
  if (!pending || typeof pending !== "object" || typeof key !== "string" || !key.trim()) throw new TypeError("Accounting pending request context is required.");
  const fingerprint = await digest(payload);
  const store = storeOrThrow(storage);
  let stored = null;
  try {
    const raw = store.getItem(storageKey(key));
    if (raw !== null) stored = validateRequest(JSON.parse(raw));
  } catch (error) {
    if (error?.code === "ACCOUNTING_AUXILIARY_PENDING_INVALID") throw error;
    throw fail("ACCOUNTING_AUXILIARY_STORAGE_UNAVAILABLE", "Impossibile leggere il token del precedente salvataggio.", error);
  }
  const memory = pending[key] ? validateRequest(pending[key]) : null;
  const existing = stored || memory;
  if (stored && memory && stored.id !== memory.id) throw fail("ACCOUNTING_AUXILIARY_PENDING_CONFLICT", "I token del salvataggio non coincidono. Verificare la Contabilità.");
  if (existing) {
    if (existing.fingerprint !== fingerprint) throw fail("ACCOUNTING_AUXILIARY_PENDING_DIFFERENT_PAYLOAD", "Il precedente salvataggio ha esito incerto: ripetere gli stessi dati prima di modificarli.");
    pending[key] = existing;
    return existing;
  }
  const id = createId ? createId() : globalThis.crypto?.randomUUID?.();
  if (typeof id !== "string" || !UUID.test(id)) throw fail("ACCOUNTING_AUXILIARY_ID_INVALID", "Identificativo di salvataggio non valido.");
  const request = { version: 1, id, fingerprint };
  try { store.setItem(storageKey(key), JSON.stringify(request)); }
  catch (error) { throw fail("ACCOUNTING_AUXILIARY_STORAGE_UNAVAILABLE", "Impossibile conservare il token prima della scrittura.", error); }
  pending[key] = request;
  return request;
}
export function clearAccountingAuxiliaryRequest({ pending, key, id, storage }) {
  try {
    const store = storeOrThrow(storage);
    const raw = store.getItem(storageKey(key));
    if (raw !== null && validateRequest(JSON.parse(raw)).id !== id) return false;
    store.removeItem(storageKey(key));
    if (pending?.[key]?.id === id) delete pending[key];
    return true;
  } catch { return false; }
}
function rowMatches(row, payload, id) {
  if (!row || row.id !== id) return false;
  return Object.keys(payload).every(key => json(row[key] ?? null) === json(payload[key] ?? null));
}
function definitive(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  if (code === "23505" || code.startsWith("08") || code === "PGRST116") return false;
  if (["22", "23", "28", "40", "42"].includes(code.slice(0, 2))) return true;
  const status = Number(error?.status);
  return Number.isInteger(status) && status >= 400 && status < 500 && ![408, 409, 425, 429, 499].includes(status);
}
const inFlightAccountingAuxiliaryInserts = new Map();

export async function insertAccountingAuxiliaryRecord({ client, table, workspaceId, condominiumId, payload, pending, storage, createId }) {
  if (!TABLES.has(table) || !client?.from || !workspaceId || !condominiumId ||
      payload?.workspace_id !== workspaceId || payload?.condominium_id !== condominiumId) {
    throw fail("ACCOUNTING_AUXILIARY_ARGUMENTS_INVALID", "Contesto del salvataggio non valido.");
  }
  const sessionResult = await client.auth.getSession();
  if (sessionResult?.error) throw sessionResult.error;
  const userId = sessionResult?.data?.session?.user?.id;
  if (!userId) throw fail("ACCOUNTING_AUXILIARY_AUTH_REQUIRED", "Sessione utente non disponibile. Accedere nuovamente.");
  const key = [userId, workspaceId, condominiumId, table].join(":");

  const existing = inFlightAccountingAuxiliaryInserts.get(key);
  if (existing) {
    const [requestedFingerprint, activeFingerprint] = await Promise.all([
      digest(payload),
      existing.fingerprintPromise,
    ]);
    if (requestedFingerprint !== activeFingerprint) {
      throw fail("ACCOUNTING_AUXILIARY_PENDING_DIFFERENT_PAYLOAD", "Un salvataggio dello stesso elemento è già in corso con dati diversi.");
    }
    return await existing.promise;
  }

  const entry = { fingerprintPromise: digest(payload), promise: null };
  inFlightAccountingAuxiliaryInserts.set(key, entry);
  entry.promise = (async () => {
    await entry.fingerprintPromise;
    const request = await getOrCreateAccountingAuxiliaryRequest({ pending, key, payload, storage, createId });
    const rowPayload = { ...payload, id: request.id };
    const write = async () => client.from(table).insert(rowPayload).select("*").maybeSingle();
    const read = async () => client.from(table).select("*").eq("id", request.id).eq("workspace_id", workspaceId).eq("condominium_id", condominiumId).maybeSingle();
    let response = null, writeError = null;
    try { response = await write(); writeError = response?.error || null; } catch (error) { writeError = error; }
    if (!writeError && response?.data && rowMatches(response.data, payload, request.id)) {
      clearAccountingAuxiliaryRequest({ pending, key, id: request.id, storage });
      return { status: "persisted", id: request.id, reconciled: false };
    }
    let reconciliation;
    try { reconciliation = await read(); } catch (error) {
      throw fail("ACCOUNTING_AUXILIARY_OUTCOME_UNKNOWN", "Esito del salvataggio non verificabile. Non ripetere con dati diversi; riprovare la riconciliazione.", error);
    }
    if (reconciliation?.error) throw fail("ACCOUNTING_AUXILIARY_OUTCOME_UNKNOWN", "Esito del salvataggio non verificabile. Il token è stato conservato per il retry.", reconciliation.error);
    if (reconciliation?.data) {
      if (rowMatches(reconciliation.data, payload, request.id)) {
        clearAccountingAuxiliaryRequest({ pending, key, id: request.id, storage });
        return { status: "persisted", id: request.id, reconciled: true };
      }
      throw fail("ACCOUNTING_AUXILIARY_ID_CONFLICT", "L'identificativo del salvataggio risulta associato a dati diversi. Verifica manuale necessaria.");
    }
    if (definitive(writeError)) {
      clearAccountingAuxiliaryRequest({ pending, key, id: request.id, storage });
      throw writeError;
    }
    throw fail("ACCOUNTING_AUXILIARY_OUTCOME_UNKNOWN", "Il server non ha confermato il salvataggio. Il token è stato conservato: riprovare con gli stessi dati.");
  })();
  try {
    return await entry.promise;
  } finally {
    if (inFlightAccountingAuxiliaryInserts.get(key) === entry) {
      inFlightAccountingAuxiliaryInserts.delete(key);
    }
  }
}
