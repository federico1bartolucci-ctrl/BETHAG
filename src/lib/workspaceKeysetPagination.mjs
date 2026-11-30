const DEFAULT_PAGE_SIZE = 1000;
const ISO_DATE_VALUE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:?[0-9]{2})?)?$/;
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

export async function loadWorkspaceKeysetRows(client, table, workspaceId, {
  columns = "*",
  orderBy = "created_at",
  pageSize = DEFAULT_PAGE_SIZE,
} = {}) {
  if (!client || typeof client.from !== "function") throw new Error("Client Supabase non disponibile.");
  if (typeof table !== "string" || !table.trim()) throw new Error("Tabella non valida.");
  if (typeof workspaceId !== "string" || !workspaceId.trim()) throw new Error("Workspace non disponibile.");
  if (typeof orderBy !== "string" || !/^[a-z_][a-z0-9_]*$/.test(orderBy)) throw new Error("Colonna di ordinamento non valida.");
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > DEFAULT_PAGE_SIZE) throw new Error("Dimensione pagina non valida.");

  const rows = [];
  let cursor = null;
  for (;;) {
    let query = client.from(table).select(columns)
      .eq("workspace_id", workspaceId)
      .order(orderBy, { ascending: true, nullsFirst: false })
      .order("id", { ascending: true });
    if (cursor) {
      if (cursor.value === null) {
        query = query.is(orderBy, null).gt("id", cursor.id);
      } else {
        const filter = orderBy + ".gt." + cursor.value
          + ",and(" + orderBy + ".eq." + cursor.value + ",id.gt." + cursor.id + ")"
          + "," + orderBy + ".is.null";
        query = query.or(filter);
      }
    }

    const { data, error } = await query.range(0, pageSize - 1);
    if (error) throw error;
    const page = data ?? [];
    if (page.length === 0) return { data: rows, error: null };
    rows.push(...page);
    if (page.length < pageSize) return { data: rows, error: null };

    const last = page[page.length - 1];
    if (typeof last?.id !== "string" || !SAFE_ID.test(last.id)) {
      throw new Error("ID non valido nel cursore di paginazione.");
    }
    const value = last[orderBy] ?? null;
    if (value !== null && (typeof value !== "string" || !ISO_DATE_VALUE.test(value))) {
      throw new Error("Valore di ordinamento non valido nel cursore di paginazione.");
    }
    cursor = { value, id: last.id };
  }
}
