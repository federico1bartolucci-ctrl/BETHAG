const CLOSABLE_WORK_STATUSES = new Set([
  "Da programmare",
  "Approvato",
  "In corso",
  "Sospeso",
]);

export function canCloseWork(status) {
  return typeof status === "string" && CLOSABLE_WORK_STATUSES.has(status);
}

/**
 * Invoke the database transaction that changes the work state and writes its
 * closure event atomically. The request ID makes a retry after a lost response
 * idempotent; the database row lock serializes different concurrent attempts.
 */
export async function closeWorkAtomically({
  invoke,
  workspaceId,
  condominiumId,
  workId,
  closureRequestId,
  actualEndDate,
}) {
  if (typeof invoke !== "function") {
    throw new TypeError("An atomic work-closure RPC is required.");
  }
  if (!workspaceId || !condominiumId || !workId || !closureRequestId || !actualEndDate) {
    throw new Error("WORK_CLOSURE_ARGUMENTS_REQUIRED");
  }

  const response = await invoke({
    p_workspace_id: workspaceId,
    p_condominium_id: condominiumId,
    p_work_id: workId,
    p_closure_request_id: closureRequestId,
    p_actual_end_date: actualEndDate,
  });

  if (response?.error) throw response.error;

  const rows = Array.isArray(response?.data)
    ? response.data
    : response?.data && typeof response.data === "object"
      ? [response.data]
      : [];

  if (rows.length !== 1) {
    throw new Error("WORK_CLOSURE_RESPONSE_UNCONFIRMED");
  }

  const row = rows[0];
  if (
    !row ||
    String(row.work_id ?? "") !== String(workId) ||
    typeof row.event_id !== "string" ||
    !row.event_id.trim()
  ) {
    throw new Error("WORK_CLOSURE_RESPONSE_UNCONFIRMED");
  }

  return row;
}
