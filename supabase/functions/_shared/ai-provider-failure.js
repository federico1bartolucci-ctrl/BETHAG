const AI_PROVIDER_FAILURES = Object.freeze({
  upload: {
    status: 502,
    code: "AI_PROVIDER_UPLOAD_FAILED",
    error: "Il servizio AI non è riuscito a ricevere i documenti. Riprova più tardi.",
  },
  analysis: {
    status: 502,
    code: "AI_PROVIDER_ANALYSIS_FAILED",
    error: "Il servizio AI non è riuscito a completare l'analisi. Riprova più tardi.",
  },
  processing: {
    status: 500,
    code: "AI_PROCESSING_FAILED",
    error: "Errore interno durante l'elaborazione AI. Riprova più tardi.",
  },
  unavailable: {
    status: 503,
    code: "AI_SERVICE_UNAVAILABLE",
    error: "Il servizio AI è temporaneamente non disponibile.",
  },
  deadline: {
    status: 504,
    code: "AI_PROCESSING_DEADLINE_EXCEEDED",
    error: "Tempo massimo di elaborazione AI superato. Riduci il numero o la dimensione dei documenti e riprova.",
  },
});

/**
 * Return a stable public response for an AI Edge Function failure.
 * Provider, database and transport diagnostics must remain in server logs;
 * callers must never serialize their raw error messages to authenticated clients.
 */
export function aiProviderFailure(phase) {
  const failure = AI_PROVIDER_FAILURES[phase];
  if (!failure) return { ...AI_PROVIDER_FAILURES.processing };
  return { ...failure };
}
