function validateId(row) {
  const id = row?.id;
  if ((typeof id !== "string" && typeof id !== "number") || !String(id).trim() ||
      (typeof id === "number" && !Number.isSafeInteger(id))) {
    throw new Error("Supplier hydration returned an invalid ID.");
  }
  return id;
}

function compareIds(left, right) {
  if (typeof left === "number" && typeof right === "number") return left - right;
  const a = String(left);
  const b = String(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareNames(left, right) {
  const leftNull = left === null || left === undefined;
  const rightNull = right === null || right === undefined;
  if (leftNull !== rightNull) return leftNull ? 1 : -1;
  if (leftNull) return 0;
  const a = String(left);
  const b = String(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

export async function loadWorkspaceSuppliers(client, workspaceId, pageSize = 1000) {
  if (!client || typeof client.from !== "function" || typeof workspaceId !== "string" || !workspaceId.trim()) {
    return { data: null, error: new Error("Workspace supplier hydration requires a client and workspace ID.") };
  }
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0 || pageSize > 1000) {
    throw new RangeError("Supplier hydration page size must be between 1 and 1000.");
  }

  const rows = [];
  const seenIds = new Set();
  let cursor = null;
  try {
    for (;;) {
      let query = client.from("suppliers")
        .select("*")
        .eq("workspace_id", workspaceId)
        .order("id", { ascending: true });
      if (cursor !== null) query = query.gt("id", cursor);

      const { data, error } = await query.range(0, pageSize - 1);
      if (error) return { data: null, error };
      if (!Array.isArray(data)) {
        return { data: null, error: new Error("Supplier hydration returned a non-array page.") };
      }

      for (const row of data) {
        const id = validateId(row);
        const key = typeof id + ":" + String(id);
        if (seenIds.has(key)) {
          return { data: null, error: new Error("Supplier hydration returned a duplicate ID.") };
        }
        seenIds.add(key);
        rows.push(row);
      }
      if (data.length < pageSize) break;

      const nextCursor = validateId(data[data.length - 1]);
      if (cursor !== null && compareIds(nextCursor, cursor) <= 0) {
        return { data: null, error: new Error("Supplier hydration cursor did not advance.") };
      }
      cursor = nextCursor;
    }
  } catch (error) {
    return { data: null, error };
  }

  rows.sort((left, right) => compareNames(left?.name, right?.name) || compareIds(left?.id, right?.id));
  return { data: rows, error: null };
}
