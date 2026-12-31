function validateId(row) {
  const id = row?.id;
  if ((typeof id !== "string" && typeof id !== "number") || !String(id).trim() ||
      (typeof id === "number" && !Number.isSafeInteger(id))) {
    throw new Error("Millesimal hydration returned an invalid ID.");
  }
  return id;
}

function compareIds(left, right) {
  if (typeof left === "number" && typeof right === "number") return left - right;
  const a = String(left);
  const b = String(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareValues(left, right) {
  const leftMissing = left === null || left === undefined;
  const rightMissing = right === null || right === undefined;
  if (leftMissing !== rightMissing) return leftMissing ? 1 : -1;
  if (leftMissing) return 0;
  if (typeof left === "number" && typeof right === "number") return left - right;
  const a = String(left);
  const b = String(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

export async function loadWorkspaceMillesimalValues(client, workspaceId, pageSize = 1000) {
  if (!client || typeof client.from !== "function" || typeof workspaceId !== "string" || !workspaceId.trim()) {
    throw new Error("Millesimal hydration requires a client and workspace ID.");
  }
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 1000) {
    throw new RangeError("Millesimal hydration page size must be between 1 and 1000.");
  }

  const rows = [];
  const seenIds = new Set();
  let cursor = null;
  for (;;) {
    let query = client.from("condominium_millesimal_values")
      .select("*")
      .eq("workspace_id", workspaceId)
      .order("id", { ascending: true });
    if (cursor !== null) query = query.gt("id", cursor);

    const { data, error } = await query.range(0, pageSize - 1);
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error("Millesimal hydration returned a non-array page.");

    for (const row of data) {
      const id = validateId(row);
      const key = typeof id + ":" + String(id);
      if (seenIds.has(key)) throw new Error("Millesimal hydration returned a duplicate ID.");
      seenIds.add(key);
      rows.push(row);
    }
    if (data.length < pageSize) break;

    const nextCursor = validateId(data[data.length - 1]);
    if (cursor !== null && compareIds(nextCursor, cursor) <= 0) {
      throw new Error("Millesimal hydration cursor did not advance.");
    }
    cursor = nextCursor;
  }

  rows.sort((left, right) =>
    compareValues(left?.table_id, right?.table_id) ||
    compareValues(left?.unit_id, right?.unit_id) ||
    compareIds(left?.id, right?.id)
  );
  return { data: rows, error: null };
}
