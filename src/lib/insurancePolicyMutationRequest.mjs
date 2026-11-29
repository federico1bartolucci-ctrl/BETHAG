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

export function getInsurancePolicyRequestFailureMessage(outcome, operation) {
  if (outcome?.status === "unknown") {
    return operation === "create"
      ? "Esito del salvataggio non verificabile. Ricarica l'elenco delle polizze prima di riprovare."
      : "Impossibile verificare il condominio per un problema di connessione. Riprova.";
  }

  const detail = typeof outcome?.error?.message === "string" && outcome.error.message.trim()
    ? outcome.error.message.trim()
    : "errore del database";

  return operation === "create"
    ? `Impossibile salvare la polizza assicurativa: ${detail}`
    : `Impossibile verificare il condominio: ${detail}`;
}
