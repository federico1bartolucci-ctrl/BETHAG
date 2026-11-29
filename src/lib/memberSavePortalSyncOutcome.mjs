/**
 * Run the post-commit Portal synchronization without hiding the outcome of
 * the already-committed member + owner-reference transaction.
 *
 * @param {() => PromiseLike<{ error?: unknown }> | { error?: unknown }} operation
 * @returns {Promise<{ status: "completed" | "failed" | "unknown", error?: unknown }>}
 */
export async function runMemberPortalAccessSync(operation) {
  try {
    const result = await operation();
    if (result?.error) {
      return { status: "failed", error: result.error };
    }
    return { status: "completed" };
  } catch (error) {
    // A rejected transport promise does not prove whether PostgREST committed
    // the update before the connection failed.
    return { status: "unknown", error };
  }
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
