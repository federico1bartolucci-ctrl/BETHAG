function normalizeIds(values, label) {
  if (!Array.isArray(values)) throw new Error(label + " must be an array.");
  const result = [];
  const seen = new Set();
  for (const value of values) {
    let id;
    if (typeof value === "number") {
      id = value;
    } else if (typeof value === "string" && /^\d+$/.test(value)) {
      id = Number(value);
    } else {
      throw new Error(label + " contains an invalid document ID.");
    }
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new Error(label + " contains an invalid document ID.");
    }
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

export function mapWorkDocumentLinkIds(rows) {
  if (!Array.isArray(rows)) {
    throw new Error("Risposta dei collegamenti documentali non valida.");
  }
  return normalizeIds(rows.map((row) => row?.document_id), "Current links");
}


export function planWorkDocumentLinkChanges(currentIds, desiredIds) {
  const current = normalizeIds(currentIds, "Current links");
  const desired = normalizeIds(desiredIds, "Desired links");
  const currentSet = new Set(current);
  const desiredSet = new Set(desired);
  return {
    toInsert: desired.filter((id) => !currentSet.has(id)),
    toDelete: current.filter((id) => !desiredSet.has(id)),
  };
}

/**
 * Add missing links before removing obsolete ones.
 * If insertion fails, no existing link is deleted. If deletion fails after
 * insertion, the extra links remain visible and a retry re-reads current IDs,
 * so it does not insert duplicates before retrying the deletion.
 */
export async function reconcileWorkDocumentLinks({
  loadCurrentIds,
  desiredIds,
  insertLinks,
  deleteLinks,
}) {
  if (typeof loadCurrentIds !== "function" || typeof insertLinks !== "function" || typeof deleteLinks !== "function") {
    throw new Error("Work-document link reconciliation requires load, insert and delete operations.");
  }
  const currentIds = await loadCurrentIds();
  const { toInsert, toDelete } = planWorkDocumentLinkChanges(currentIds, desiredIds);
  if (toInsert.length) await insertLinks(toInsert);
  if (toDelete.length) await deleteLinks(toDelete);
  return { inserted: toInsert, deleted: toDelete };
}


/**
 * Replace a work's complete document-link set through one authenticated
 * PostgreSQL transaction. The expected snapshot is a compare-and-swap guard:
 * stale conflicting edits are rejected, while a retry whose desired set is
 * already persisted is treated as idempotent success.
 */
export async function replaceWorkDocumentLinksAtomically({
  invoke,
  workspaceId,
  condominiumId,
  workId,
  expectedDocumentIds,
  desiredDocumentIds,
}) {
  if (typeof invoke !== "function") {
    throw new Error("Atomic work-document replacement requires an RPC invoker.");
  }
  if (![workspaceId, condominiumId, workId].every((value) => typeof value === "string" && value.trim())) {
    throw new Error("Atomic work-document replacement requires a complete scope.");
  }

  const expected = normalizeIds(expectedDocumentIds, "Expected links").sort((a, b) => a - b);
  const desired = normalizeIds(desiredDocumentIds, "Desired links").sort((a, b) => a - b);
  const response = await invoke({
    p_workspace_id: workspaceId,
    p_condominium_id: condominiumId,
    p_work_id: workId,
    p_expected_document_ids: expected,
    p_document_ids: desired,
  });

  if (response?.error) throw response.error;
  const rows = Array.isArray(response?.data)
    ? response.data
    : response?.data && typeof response.data === "object"
      ? [response.data]
      : [];
  if (rows.length !== 1) {
    throw new Error("WORK_DOCUMENT_LINKS_RESPONSE_UNCONFIRMED");
  }

  const row = rows[0];
  const linkedCount = Number(row?.linked_count);
  if (
    row?.work_id !== workId ||
    !Number.isSafeInteger(linkedCount) ||
    linkedCount !== desired.length ||
    typeof row?.changed !== "boolean"
  ) {
    throw new Error("WORK_DOCUMENT_LINKS_RESPONSE_UNCONFIRMED");
  }

  return { workId, linkedCount, changed: row.changed };
}
