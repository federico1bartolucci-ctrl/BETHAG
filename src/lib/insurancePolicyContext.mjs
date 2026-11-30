export function isInsurancePolicyContextCurrent(expected, current) {
  return typeof expected?.workspaceId === "string"
    && expected.workspaceId.trim().length > 0
    && expected.workspaceId === current?.workspaceId
    && Number.isSafeInteger(expected?.condominiumId)
    && expected.condominiumId > 0
    && expected.condominiumId === current?.condominiumId;
}

export function selectVisibleInsurancePoliciesForContext({
  policies,
  policiesWorkspaceId,
  policiesCondominiumId,
  workspaceId,
  condominiumId,
}) {
  if (!isInsurancePolicyContextCurrent(
    { workspaceId: policiesWorkspaceId, condominiumId: policiesCondominiumId },
    { workspaceId, condominiumId },
  ) || !Array.isArray(policies)) return [];
  return policies;
}
