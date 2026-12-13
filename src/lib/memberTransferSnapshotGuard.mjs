export function createScopedSnapshotRequestSequence() {
  let current = 0;
  return {
    begin(scopeKey, currentScopeKey) {
      if (typeof scopeKey !== "string" || !scopeKey || scopeKey !== currentScopeKey) return null;
      current += 1;
      return Object.freeze({ sequence: current, scopeKey });
    },
    invalidate() {
      current += 1;
      return current;
    },
    isCurrent(request, currentScopeKey) {
      return Boolean(request) &&
        Number.isSafeInteger(request.sequence) &&
        request.sequence === current &&
        request.scopeKey === currentScopeKey;
    },
  };
}

export function getVisibleMemberTransferSnapshot(state, scopeKey) {
  const data = state?.data;
  if (state?.scopeKey !== scopeKey || !data || typeof data !== "object" || Array.isArray(data)) return {};
  return data;
}

export async function runScopedMemberTransferSnapshotLoad({
  guard,
  scopeKey,
  getCurrentScope,
  load,
  onStart,
  onSuccess,
  onError,
  onFinish,
}) {
  if (
    !guard || typeof guard.begin !== "function" || typeof guard.invalidate !== "function" ||
    typeof guard.isCurrent !== "function" || typeof getCurrentScope !== "function" ||
    typeof load !== "function" || typeof onStart !== "function" ||
    typeof onSuccess !== "function" || typeof onError !== "function" ||
    typeof onFinish !== "function" || typeof scopeKey !== "string" || !scopeKey
  ) {
    throw new TypeError("Member-transfer snapshot loader requires a complete scoped request contract.");
  }

  const request = guard.begin(scopeKey, getCurrentScope());
  if (!request) return { status: "stale", applied: false };

  onStart();
  try {
    const data = await load();
    if (!guard.isCurrent(request, getCurrentScope())) return { status: "stale", applied: false };
    onSuccess(data);
    return { status: "applied", applied: true };
  } catch (error) {
    if (!guard.isCurrent(request, getCurrentScope())) return { status: "stale", applied: false };
    onError(error);
    return { status: "failed", applied: false, error };
  } finally {
    if (guard.isCurrent(request, getCurrentScope())) onFinish();
  }
}
