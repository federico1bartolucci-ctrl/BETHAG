const NOT_ATTEMPTED = "not_attempted";

function outcome(attempted, confirmed) {
  if (confirmed) return "confirmed";
  return attempted ? "unknown" : NOT_ATTEMPTED;
}

/**
 * Describes externally visible side effects after a resident invitation fails.
 * A request/transport error after a write was started is treated as unknown,
 * never as proof that the write did not commit.
 */
export function buildResidentInviteFailureState({
  failureStage = "unknown",
  invitationAttempted = false,
  invitationSent = false,
  invitationRejected = false,
  existingAuthUserResolved = false,
  memberLinkAttempted = false,
  memberLinked = false,
  memberLinkNotApplied = false,
  profileWriteAttempted = false,
  profilePersisted = false,
  portalWriteAttempted = false,
  portalAccessPersisted = false,
} = {}) {
  const invitationOutcome = invitationSent
    ? "sent"
    : existingAuthUserResolved
      ? "existing_account"
      : invitationRejected
        ? "rejected"
        : invitationAttempted
          ? "unknown"
          : NOT_ATTEMPTED;
  const memberLinkOutcome = memberLinked
    ? "confirmed"
    : memberLinkNotApplied
      ? "not_applied"
      : outcome(memberLinkAttempted, false);
  const profileOutcome = outcome(profileWriteAttempted, profilePersisted);
  const portalAccessOutcome = outcome(portalWriteAttempted, portalAccessPersisted);

  const requiresReconciliation =
    invitationOutcome === "sent" ||
    invitationOutcome === "unknown" ||
    memberLinkOutcome === "confirmed" ||
    memberLinkOutcome === "unknown" ||
    profileOutcome === "confirmed" ||
    profileOutcome === "unknown" ||
    portalAccessOutcome === "confirmed" ||
    portalAccessOutcome === "unknown";

  return {
    failureStage: String(failureStage || "unknown"),
    invitationOutcome,
    memberLinkOutcome,
    profileOutcome,
    portalAccessOutcome,
    requiresReconciliation,
  };
}
