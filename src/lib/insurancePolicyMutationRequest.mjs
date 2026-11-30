export async function runInsurancePolicyRequest(request) {
  try {
    const result = await request();
    if (!result || typeof result !== "object" || !Object.prototype.hasOwnProperty.call(result, "error")) {
      return {
        status: "unknown",
        data: null,
        error: new TypeError("Risposta Supabase non valida."),
      };
    }
    if (result.error) {
      return {
        status: "failed",
        data: result.data ?? null,
        error: result.error,
      };
    }
    return {
      status: "completed",
      data: result.data ?? null,
      error: null,
    };
  } catch (error) {
    return {
      status: "unknown",
      data: null,
      error,
    };
  }
}

export async function runInsurancePolicyMutation(request) {
  try {
    const value = await request();
    if (typeof value !== "string" || !value.trim()) {
      return {
        status: "unknown",
        value: null,
        error: new TypeError("Esito della modifica della polizza non verificabile."),
      };
    }
    return {
      status: "completed",
      value,
      error: null,
    };
  } catch (error) {
    // update/delete helpers throw both returned database errors and transport
    // failures. Without a confirmed response, the UI must not claim rollback.
    return {
      status: "unknown",
      value: null,
      error,
    };
  }
}

export function getInsurancePolicyRequestFailureMessage(outcome, operation) {
  if (outcome?.status === "unknown") {
    if (operation === "create") {
      return "Esito del salvataggio non verificabile. Ricarica l'elenco delle polizze prima di riprovare.";
    }
    if (operation === "update") {
      return "Esito della modifica non verificabile. Ricarica l'elenco delle polizze e verifica il risultato prima di riprovare.";
    }
    if (operation === "delete") {
      return "Esito dell'eliminazione non verificabile. Ricarica l'elenco delle polizze e verifica il risultato prima di riprovare.";
    }
    return "Impossibile verificare il condominio per un problema di connessione. Riprova.";
  }

  const detail = typeof outcome?.error?.message === "string" && outcome.error.message.trim()
    ? outcome.error.message.trim()
    : "errore del database";

  return operation === "create"
    ? `Impossibile salvare la polizza assicurativa: ${detail}`
    : `Impossibile verificare il condominio: ${detail}`;
}

export async function handleInsurancePolicyCreateFailure({ outcome, resetForm, reloadPolicies, notify }) {
  const message = getInsurancePolicyRequestFailureMessage(outcome, "create");
  if (outcome?.status === "unknown") {
    // A lost INSERT response may still have committed. Close the form so the
    // same payload cannot be submitted again, then inspect authoritative state.
    resetForm();
    try {
      await reloadPolicies();
    } catch {
      // Keep the original uncertain outcome visible even if refresh also fails.
    }
  }
  notify(message);
  return { status: outcome?.status ?? "unknown", message };
}
