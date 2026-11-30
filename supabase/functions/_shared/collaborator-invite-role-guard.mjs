/**
 * A workspace legacy identity already assigned to a non-collaborator role
 * must not be silently converted by the collaborator invitation endpoint.
 * Role changes require an explicit, separately authorized workflow.
 */
export function getCollaboratorInviteRoleConflict(existingRole) {
  if (existingRole === null || existingRole === undefined || existingRole === "collaborator") {
    return null;
  }

  if (existingRole === "admin") {
    return {
      error: "L'account è già amministratore del workspace e non può essere convertito in collaboratore tramite invito.",
      code: "COLLABORATOR_INVITE_ADMIN_DOWNGRADE_BLOCKED",
    };
  }

  return {
    error: "L'identificativo è già associato a un account con un ruolo non collaboratore. Per cambiare ruolo utilizza la procedura dedicata.",
    code: "COLLABORATOR_INVITE_ROLE_CONFLICT",
  };
}
