/**
 * Run the post-commit Portal synchronization without hiding the outcome of
 * the already-committed member + owner-reference transaction.
 *
 * A successful HTTP response is not enough: PostgREST UPDATE without a
 * returned row can mean that no target matched (or that the outcome cannot
 * be verified under the active visibility policy).
 *
 * @param {() => PromiseLike<{ data?: { id?: string | number } | null, error?: unknown }> | { data?: { id?: string | number } | null, error?: unknown }} operation
 * @returns {Promise<{ status: "completed" | "failed" | "unknown", error?: unknown }>}
 */
export async function runMemberPortalAccessSync(operation) {
  try {
    const result = await operation();
    if (!result || typeof result !== "object") {
      return {
        status: "unknown",
        error: new Error("Risposta dell'aggiornamento Portal non verificabile."),
      };
    }
    if (result.error) {
      return { status: "failed", error: result.error };
    }

    const id = result.data?.id;
    const hasReturnedRow =
      (typeof id === "string" && id.trim().length > 0) ||
      (typeof id === "number" && Number.isFinite(id));
    if (!hasReturnedRow) {
      return {
        status: "unknown",
        error: new Error("L'aggiornamento Portal non ha restituito la riga prevista."),
      };
    }

    return { status: "completed" };
  } catch (error) {
    // A rejected transport promise does not prove whether PostgREST committed
    // the update before the connection failed.
    return { status: "unknown", error };
  }
}

/**
 * Resolve a Portal row only when the previous-member identity matches exactly
 * one row. Never issue a broad update when the lookup is empty or ambiguous.
 *
 * @param {Array<{ id?: string | number }>} rows
 * @param {{ allowMissing?: boolean }} [options]
 * @returns {string | number | null}
 */
export function resolveUniquePortalAccessId(rows, options = {}) {
  if (!Array.isArray(rows)) {
    throw new TypeError("Elenco accessi Portale non verificabile.");
  }
  if (rows.length === 0) {
    if (options.allowMissing === true) return null;
    throw new Error("Nessun accesso Portale corrispondente al condòmino precedente.");
  }
  if (rows.length !== 1) {
    throw new Error("Corrispondenza ambigua: più accessi Portale corrispondono al condòmino precedente.");
  }

  const id = rows[0]?.id;
  const validId =
    (typeof id === "string" && id.trim().length > 0) ||
    (typeof id === "number" && Number.isFinite(id));
  if (!validId) {
    throw new Error("Identificativo dell'accesso Portale non valido.");
  }
  return id;
}

/**
 * @param {{ status: string, error?: unknown }} outcome
 * @param {string | null} [savedUnitId]
 * @returns {Error}
 */
export function createMemberSavePartialError(outcome, savedUnitId = null) {
  if (outcome?.status !== "failed" && outcome?.status !== "unknown") {
    throw new TypeError("Esito Portal non valido per un salvataggio parziale.");
  }

  const message = outcome.status === "failed"
    ? "Il condòmino e i riferimenti di proprietà sono stati salvati, ma l'aggiornamento dell'accesso al Portale è fallito. Ricarica i dati e verifica l'accesso al Portale prima di ripetere l'operazione."
    : "Il condòmino e i riferimenti di proprietà sono stati salvati, ma l'esito dell'aggiornamento dell'accesso al Portale è incerto. Verifica l'accesso al Portale prima di ripetere l'operazione.";

  const error = new Error(message);
  Object.assign(error, {
    name: "CondominiumMemberPartialSaveError",
    code: "CONDOMINIUM_MEMBER_PARTIAL_SAVE",
    failureStage: "portal_access_sync",
    memberAndOwnerReferences: "confirmed",
    portalAccessSync: outcome.status,
    savedUnitId: savedUnitId ?? null,
  });
  if (outcome.error !== undefined) {
    Object.defineProperty(error, "cause", {
      value: outcome.error,
      configurable: true,
    });
  }
  return error;
}
