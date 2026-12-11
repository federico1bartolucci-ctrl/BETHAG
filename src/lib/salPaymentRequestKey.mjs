const REQUEST_KEY_PREFIX = "bethag:sal-payment-request:v1:";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function requestError(code, message, cause) {
  const error = new Error(message); error.code = code;
  if (cause !== undefined) error.cause = cause;
  return error;
}
function requestStorageKey(workspaceId, actorId, progressId) {
  return REQUEST_KEY_PREFIX + workspaceId + ":" + actorId + ":" + progressId;
}
export function isValidSalCalendarDate(value) {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1];
}
function buildFingerprint({ workspaceId, actorId, condominiumId, workId, progressId, entryDate, amount, notes = "" }) {
  for (const value of [workspaceId, actorId, condominiumId, workId, progressId, entryDate]) {
    if (typeof value !== "string" || !value.trim()) throw requestError("SAL_PAYMENT_REQUEST_ARGUMENTS_INVALID", "Contesto del pagamento SAL incompleto.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entryDate)) throw requestError("SAL_PAYMENT_REQUEST_ARGUMENTS_INVALID", "Data del pagamento SAL non valida.");
  if (typeof notes !== "string") throw requestError("SAL_PAYMENT_REQUEST_ARGUMENTS_INVALID", "Note del pagamento SAL non valide.");
  const numericAmount = Number(amount), amountCents = Math.round(numericAmount * 100);
  if (!Number.isFinite(numericAmount) || amountCents <= 0 || !Number.isSafeInteger(amountCents) || Math.abs(numericAmount - amountCents / 100) > 0.000001) {
    throw requestError("SAL_PAYMENT_REQUEST_ARGUMENTS_INVALID", "Importo del pagamento SAL non valido.");
  }
  return JSON.stringify([workspaceId, actorId, condominiumId, workId, progressId, entryDate, amountCents, notes]);
}
function createRequestId(createId) {
  const factory = createId || (() => {
    if (typeof globalThis.crypto?.randomUUID !== "function") throw requestError("SAL_PAYMENT_REQUEST_ID_UNAVAILABLE", "Impossibile generare l'identificativo univoco del pagamento SAL.");
    return globalThis.crypto.randomUUID();
  });
  const value = factory();
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) throw requestError("SAL_PAYMENT_REQUEST_ID_INVALID", "Identificativo univoco del pagamento SAL non valido.");
  return value;
}
export function getSalPaymentRequestStorage() {
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}
export function getOrCreateSalPaymentRequestId({ storage, workspaceId, actorId, condominiumId, workId, progressId, entryDate, amount, notes = "", createId }) {
  if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") {
    throw requestError("SAL_PAYMENT_REQUEST_STORAGE_UNAVAILABLE", "Memoria locale non disponibile: pagamento SAL interrotto per sicurezza.");
  }
  const fingerprint = buildFingerprint({ workspaceId, actorId, condominiumId, workId, progressId, entryDate, amount, notes });
  const key = requestStorageKey(workspaceId, actorId, progressId);
  let raw;
  try { raw = storage.getItem(key); } catch (error) {
    throw requestError("SAL_PAYMENT_REQUEST_STORAGE_UNAVAILABLE", "Impossibile verificare una richiesta di pagamento SAL precedente.", error);
  }
  if (raw !== null) {
    let existing;
    try { existing = JSON.parse(raw); } catch (error) {
      throw requestError("SAL_PAYMENT_REQUEST_PENDING_UNREADABLE", "Esiste una richiesta di pagamento SAL non leggibile. Verificare prima la Contabilità; non creare un nuovo pagamento.", error);
    }
    if (existing?.version !== 1 || typeof existing.requestId !== "string" || !UUID_PATTERN.test(existing.requestId) || typeof existing.fingerprint !== "string") {
      throw requestError("SAL_PAYMENT_REQUEST_PENDING_UNREADABLE", "Esiste una richiesta di pagamento SAL non verificabile. Verificare prima la Contabilità; non creare un nuovo pagamento.");
    }
    if (existing.fingerprint !== fingerprint) {
      throw requestError("SAL_PAYMENT_REQUEST_PENDING_DIFFERENT_PAYLOAD", "Esiste un pagamento SAL precedente con esito non confermato. Ripetere gli stessi dati oppure verificare prima il registro contabile; non inviare un importo diverso.");
    }
    return existing.requestId;
  }
  const requestId = createRequestId(createId);
  try { storage.setItem(key, JSON.stringify({ version: 1, requestId, fingerprint })); } catch (error) {
    throw requestError("SAL_PAYMENT_REQUEST_STORAGE_UNAVAILABLE", "Impossibile conservare l'identificativo del pagamento SAL. Operazione interrotta per evitare duplicati.", error);
  }
  return requestId;
}
export function clearSalPaymentRequestId({ storage, workspaceId, actorId, progressId, requestId }) {
  if (!storage || typeof storage.getItem !== "function" || typeof storage.removeItem !== "function") return false;
  const key = requestStorageKey(workspaceId, actorId, progressId);
  try {
    const raw = storage.getItem(key);
    if (raw === null) return true;
    const existing = JSON.parse(raw);
    if (requestId && existing?.requestId !== requestId) return false;
    storage.removeItem(key); return true;
  } catch { return false; }
}
export function isDefinitiveSalPaymentRpcRejection(error) {
  const code = error?.code;
  if (typeof code !== "string" || !/^[0-9A-Z]{5}$/.test(code)) return false;
  if (code === "40003" || code === "08007") return false;
  return !["08", "40", "53", "57", "58"].includes(code.slice(0, 2));
}
function ambiguousOutcome(error) {
  return requestError("SAL_PAYMENT_OUTCOME_UNCONFIRMED", "Esito del pagamento non confermato. Non ripetere il pagamento con un nuovo identificativo: riprovare con gli stessi dati; il database riconoscerà l'operazione già registrata.", error);
}
export function getSalPaymentRequestLockManager() {
  try {
    const locks = globalThis.navigator?.locks;
    return locks && typeof locks.request === "function" ? locks : null;
  } catch {
    return null;
  }
}

export async function invokeSalPaymentRpcWithIdempotency({
  storage, lockManager = getSalPaymentRequestLockManager(),
  workspaceId, actorId, condominiumId, workId, progressId,
  entryDate, amount, notes = "", invoke, createId,
}) {
  if (typeof invoke !== "function") throw new TypeError("SAL payment RPC invoker is required.");
  if (!lockManager || typeof lockManager.request !== "function") {
    throw requestError(
      "SAL_PAYMENT_LOCK_UNAVAILABLE",
      "Blocco multi-scheda non disponibile: pagamento SAL interrotto per evitare duplicati.",
    );
  }

  // localStorage get/set is not an atomic compare-and-set. Hold an origin-wide
  // exclusive Web Lock from token lookup through definitive RPC outcome so two
  // tabs cannot mint different request IDs for the same SAL concurrently.
  const lockName = requestStorageKey(workspaceId, actorId, progressId);
  return lockManager.request(lockName, { mode: "exclusive" }, async () => {
    const requestId = getOrCreateSalPaymentRequestId({
      storage, workspaceId, actorId, condominiumId, workId, progressId,
      entryDate, amount, notes, createId,
    });
    let response;
    try {
      response = await invoke(requestId);
    } catch (error) {
      if (isDefinitiveSalPaymentRpcRejection(error)) {
        clearSalPaymentRequestId({ storage, workspaceId, actorId, progressId, requestId });
        throw error;
      }
      throw ambiguousOutcome(error);
    }
    if (response?.error) {
      if (isDefinitiveSalPaymentRpcRejection(response.error)) {
        clearSalPaymentRequestId({ storage, workspaceId, actorId, progressId, requestId });
        throw response.error;
      }
      throw ambiguousOutcome(response.error);
    }
    const paymentEntryId = typeof response?.data === "string" && response.data.trim()
      ? response.data : null;
    if (!paymentEntryId) throw ambiguousOutcome(new Error("RPC response did not confirm a payment entry ID."));
    const requestKeyCleared = clearSalPaymentRequestId({ storage, workspaceId, actorId, progressId, requestId });
    return { paymentEntryId, requestId, requestKeyCleared };
  });
}
