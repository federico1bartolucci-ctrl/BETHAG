function validateId(row) {
  const id = row?.id;
  if ((typeof id !== "string" && typeof id !== "number") ||
      !String(id).trim() ||
      (typeof id === "number" && !Number.isSafeInteger(id))) {
    throw new Error("ID accounting non valido.");
  }
  return id;
}

function compareIds(left, right) {
  if (typeof left === "number" && typeof right === "number") return left - right;
  const a = String(left);
  const b = String(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareValues(left, right, nullsFirst) {
  const leftNull = left === null || left === undefined;
  const rightNull = right === null || right === undefined;
  if (leftNull && rightNull) return 0;
  if (leftNull) return nullsFirst ? -1 : 1;
  if (rightNull) return nullsFirst ? 1 : -1;
  if (typeof left === "number" && typeof right === "number") return left - right;
  const a = String(left);
  const b = String(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateOrders(orderBy) {
  if (!Array.isArray(orderBy)) throw new Error("Ordinamento accounting non valido.");
  const orders = orderBy.map((order) => {
    if (!order || typeof order.column !== "string" ||
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(order.column) ||
        (order.ascending !== undefined && typeof order.ascending !== "boolean") ||
        (order.nullsFirst !== undefined && typeof order.nullsFirst !== "boolean")) {
      throw new Error("Ordinamento accounting non valido.");
    }
    const ascending = order.ascending !== false;
    return { column: order.column, ascending, nullsFirst: order.nullsFirst === undefined ? !ascending : order.nullsFirst };
  });
  if (!orders.some(({ column }) => column === "id")) orders.push({ column: "id", ascending: true, nullsFirst: false });
  return orders;
}

function ensureSelectedColumns(select, requiredColumns) {
  if (typeof select !== "string" || !select.trim()) throw new Error("Proiezione accounting non valida.");
  const tokens = select.split(",").map((token) => token.trim()).filter(Boolean);
  if (tokens.includes("*")) return { querySelect: select, addedColumns: [] };
  const addedColumns = [];
  for (const column of requiredColumns) {
    if (!tokens.includes(column)) {
      tokens.push(column);
      addedColumns.push(column);
    }
  }
  return { querySelect: tokens.join(", "), addedColumns };
}

export async function loadWorkspacePaginatedRows(client, table, workspaceId, options = {}) {
  const { select = "*", orderBy = [], pageSize = 1000 } = options;
  if (!client || typeof client.from !== "function") throw new Error("Client Supabase non disponibile.");
  if (typeof table !== "string" || !table.trim()) throw new Error("Tabella accounting non valida.");
  if (typeof workspaceId !== "string" || !workspaceId.trim()) throw new Error("Workspace non disponibile.");
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) throw new Error("Dimensione pagina non valida.");

  const orders = validateOrders(orderBy);
  const projection = ensureSelectedColumns(select, orders.map(({ column }) => column));
  const rows = [];
  const seenIds = new Set();
  let cursor = null;

  // Fetch by immutable primary key. Business fields used for display ordering
  // can change while pages are loading, so they must never be the cursor.
  for (;;) {
    let query = client.from(table).select(projection.querySelect)
      .eq("workspace_id", workspaceId)
      .order("id", { ascending: true });
    if (cursor !== null) query = query.gt("id", cursor);

    const { data, error } = await query.range(0, pageSize - 1);
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error("Pagina accounting non valida.");

    for (const row of data) {
      const id = validateId(row);
      const key = typeof id + ":" + String(id);
      if (seenIds.has(key)) throw new Error("La paginazione accounting ha restituito un ID duplicato.");
      seenIds.add(key);
      rows.push(row);
    }
    if (data.length < pageSize) break;

    const nextCursor = validateId(data[data.length - 1]);
    if (cursor !== null && compareIds(nextCursor, cursor) <= 0) {
      throw new Error("Il cursore accounting non avanza.");
    }
    cursor = nextCursor;
  }

  rows.sort((left, right) => {
    for (const order of orders) {
      const leftValue = left?.[order.column];
      const rightValue = right?.[order.column];
      const leftNull = leftValue === null || leftValue === undefined;
      const rightNull = rightValue === null || rightValue === undefined;
      if (leftNull !== rightNull) return leftNull === order.nullsFirst ? -1 : 1;
      if (leftNull && rightNull) continue;
      const compared = compareValues(leftValue, rightValue, order.nullsFirst);
      if (compared) return order.ascending ? compared : -compared;
    }
    return 0;
  });

  const data = projection.addedColumns.length
    ? rows.map((row) => {
        const result = { ...row };
        for (const column of projection.addedColumns) delete result[column];
        return result;
      })
    : rows;
  return { data, error: null };
}
