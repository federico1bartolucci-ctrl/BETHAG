export const LAST_ACTIVE_WORKSPACE_ADMIN_MESSAGE =
  "Non puoi eliminare il profilo perché sei l'unico amministratore attivo di un workspace. Prima nomina un altro amministratore o trasferisci la gestione.";

export const DELETE_ACCOUNT_INTERNAL_ERROR_MESSAGE =
  "Errore interno durante l'eliminazione del profilo. Riprova più tardi.";

export function createDeleteAccountInternalErrorResponse() {
  return Response.json(
    { error: DELETE_ACCOUNT_INTERNAL_ERROR_MESSAGE },
    { status: 500 },
  );
}

export function createDeleteAccountFailureResponse(
  error,
  { lastActiveWorkspaceAdmin = false } = {},
) {
  const message = typeof error?.message === "string" ? error.message : "";

  if (
    lastActiveWorkspaceAdmin ||
    message.includes("LAST_ACTIVE_WORKSPACE_ADMIN")
  ) {
    return Response.json(
      { error: LAST_ACTIVE_WORKSPACE_ADMIN_MESSAGE },
      { status: 409 },
    );
  }

  // Provider/database details belong in server-side logs, never in the API response.
  return createDeleteAccountInternalErrorResponse();
}
