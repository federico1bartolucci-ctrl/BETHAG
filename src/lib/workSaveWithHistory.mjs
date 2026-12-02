const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requestError(code, message, cause) {
  const error = new Error(message);
  error.code = code;
  if (cause !== undefined) error.cause = cause;
  return error;
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value).sort().map(key => [key, canonicalize(value[key])]),
    );
  }
  return value;
}

export function workSaveFingerprint(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new TypeError("Work save payload must be a plain object.");
  }
  return JSON.stringify(canonicalize(payload));
}

function createUuid(createId) {
  const factory = createId || (() => {
    if (typeof globalThis.crypto?.randomUUID !== "function") {
      throw requestError("WORK_SAVE_REQUEST_ID_UNAVAILABLE", "Impossibile generare l'identificativo del salvataggio intervento.");
    }
    return globalThis.crypto.randomUUID();
  });
  const value = factory();
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw requestError("WORK_SAVE_REQUEST_ID_INVALID", "Identificativo del salvataggio intervento non valido.");
  }
  return value;
}

/**
 * Keep one stable work/event identity while a save outcome is uncertain.
 * The caller owns the map (normally a React ref), so a retry in the same
 * mounted Register session cannot create a second work or history event.
 */
export function getOrCreateWorkSaveRequest({
  pending,
  key,
  workId = null,
  payload,
  eventDate,
  createId,
}) {
  if (!pending || typeof pending !== "object" || Array.isArray(pending)) {
    throw new TypeError("Pending work-save request map is required.");
  }
  if (typeof key !== "string" || !key.trim()) {
    throw requestError("WORK_SAVE_REQUEST_ARGUMENTS_INVALID", "Contesto del salvataggio intervento incompleto.");
  }
  if (typeof eventDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
    throw requestError("WORK_SAVE_EVENT_DATE_INVALID", "Data dello storico intervento non valida.");
  }

  const fingerprint = workSaveFingerprint(payload);
  const existing = pending[key];
  if (existing) {
    if (
      existing.version !== 1 ||
      typeof existing.workId !== "string" ||
      !existing.workId.trim() ||
      typeof existing.eventId !== "string" ||
      !UUID_PATTERN.test(existing.eventId) ||
      typeof existing.fingerprint !== "string" ||
      typeof existing.eventDate !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(existing.eventDate)
    ) {
      throw requestError("WORK_SAVE_PENDING_UNREADABLE", "Esiste un salvataggio precedente non verificabile. Verificare l'intervento prima di riprovare.");
    }
    if (workId && existing.workId !== workId) {
      throw requestError("WORK_SAVE_PENDING_SCOPE_MISMATCH", "Il salvataggio precedente appartiene a un altro intervento.");
    }
    if (existing.fingerprint !== fingerprint) {
      throw requestError("WORK_SAVE_PENDING_DIFFERENT_PAYLOAD", "Esiste un salvataggio precedente con esito non confermato. Ripetere gli stessi dati prima di modificarli.");
    }
    return existing;
  }

  const request = {
    version: 1,
    workId: workId || createUuid(createId),
    eventId: createUuid(createId),
    fingerprint,
    eventDate,
  };
  pending[key] = request;
  return request;
}

export function clearWorkSaveRequest({ pending, key, workId, eventId }) {
  if (!pending || typeof pending !== "object" || typeof key !== "string") return false;
  const existing = pending[key];
  if (!existing) return true;
  if (existing.workId !== workId || existing.eventId !== eventId) return false;
  delete pending[key];
  return true;
}

function singleRow(data) {
  if (Array.isArray(data)) return data.length === 1 ? data[0] : null;
  return data && typeof data === "object" ? data : null;
}

function outcomeError(code, message, cause, workId, eventId) {
  const error = requestError(code, message, cause);
  if (workId) error.workId = workId;
  if (eventId) error.eventId = eventId;
  return error;
}

async function writeAndReconcile({
  write,
  read,
  expectedId,
  matches,
  unresolvedCode,
  unresolvedMessage,
  originalErrorWhenAbsent = false,
  workId,
  eventId,
}) {
  let response = null;
  let writeError = null;
  try {
    response = await write();
    writeError = response?.error || null;
  } catch (error) {
    writeError = error;
  }

  const returned = singleRow(response?.data);
  if (!writeError && returned && String(returned.id ?? "") === String(expectedId) && matches(returned)) {
    return { row: returned, reconciled: false };
  }

  let readResponse;
  try {
    readResponse = await read();
  } catch (error) {
    throw outcomeError(unresolvedCode, unresolvedMessage, error, workId, eventId);
  }
  if (readResponse?.error) {
    throw outcomeError(unresolvedCode, unresolvedMessage, readResponse.error, workId, eventId);
  }

  const existing = singleRow(readResponse?.data);
  if (existing && matches(existing)) {
    return { row: existing, reconciled: true };
  }

  if (writeError && originalErrorWhenAbsent) throw writeError;
  throw outcomeError(unresolvedCode, unresolvedMessage, writeError, workId, eventId);
}

/**
 * Save the work row and its history event with stable primary keys.
 * A lost HTTP response is reconciled by reading those exact IDs before a
 * retry is allowed to create anything. The two writes are not one SQL
 * transaction; a missing history event remains retryable with the same IDs.
 */
export async function saveWorkWithHistory({
  workId,
  eventId,
  writeWork,
  readWork,
  matchesWork,
  writeEvent,
  readEvent,
  matchesEvent,
}) {
  if (!workId || !eventId || typeof writeWork !== "function" ||
      typeof readWork !== "function" || typeof matchesWork !== "function" ||
      typeof writeEvent !== "function" || typeof readEvent !== "function" ||
      typeof matchesEvent !== "function") {
    throw requestError("WORK_SAVE_ARGUMENTS_INVALID", "Dati insufficienti per salvare intervento e storico.");
  }

  await writeAndReconcile({
    write: writeWork,
    read: readWork,
    expectedId: workId,
    matches: matchesWork,
    unresolvedCode: "WORK_SAVE_OUTCOME_UNCONFIRMED",
    unresolvedMessage: "Esito del salvataggio intervento non confermato.",
    originalErrorWhenAbsent: true,
    workId,
    eventId,
  });

  try {
    await writeAndReconcile({
      write: writeEvent,
      read: readEvent,
      expectedId: eventId,
      matches: matchesEvent,
      unresolvedCode: "WORK_SAVE_HISTORY_UNCONFIRMED",
      unresolvedMessage: "Intervento salvato, ma la registrazione dello storico non è confermata.",
      originalErrorWhenAbsent: false,
      workId,
      eventId,
    });
  } catch (error) {
    if (error && typeof error === "object") {
      error.workSaved = true;
      error.workId = workId;
      error.eventId = eventId;
    }
    throw error;
  }

  return { workId, eventId };
}
