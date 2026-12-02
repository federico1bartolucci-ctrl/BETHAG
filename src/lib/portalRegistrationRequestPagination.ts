const PAGE_SIZE = 1000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function loadPortalRegistrationRequests(client: any, workspaceId: string) {
  if (!workspaceId) return [];
  const scopedWorkspaceId = requireUuid(workspaceId, "workspace ID");
  if (!client || typeof client.rpc !== "function") {
    throw new TypeError("Il client Portal non supporta le chiamate RPC.");
  }

  const rows: any[] = [];
  const seenIds = new Set<string>();
  let cursor: string | null = null;

  for (;;) {
    const { data, error } = await client.rpc("list_portal_registration_requests", {
      p_workspace_id: scopedWorkspaceId,
      p_after_id: cursor,
      p_page_size: PAGE_SIZE,
    });

    if (error) throw error;
    if (!Array.isArray(data) || data.length > PAGE_SIZE) {
      throw new Error("Pagina richieste portale non valida.");
    }

    let lastId = cursor;
    for (const row of data) {
      const id = requireUuid(row?.id, "request ID");
      if (lastId !== null && id <= lastId) {
        throw new Error("La paginazione delle richieste portale non avanza in ordine UUID.");
      }
      lastId = id;

      if (seenIds.has(id)) {
        throw new Error("La paginazione delle richieste portale ha restituito un ID duplicato.");
      }
      seenIds.add(id);

      if (row?.workspace_id === null) {
        if (typeof row?.condominium_name !== "string" || !row.condominium_name.trim()) {
          throw new Error("Richiesta portale non assegnata priva del condominio richiesto.");
        }
      } else if (requireUuid(row?.workspace_id, "request workspace ID") !== scopedWorkspaceId) {
        throw new Error("La richiesta portale restituita appartiene a un altro workspace.");
      }

      if (row?.status !== "pending" && row?.status !== "email_mismatch") {
        throw new Error("La richiesta portale restituita non è in uno stato gestibile.");
      }

      rows.push(row);
    }

    if (data.length < PAGE_SIZE) break;
    if (lastId === null || (cursor !== null && lastId <= cursor)) {
      throw new Error("Il cursore delle richieste portale non avanza.");
    }
    cursor = lastId;
  }

  return rows.sort((a, b) =>
    String(b.created_at || "").localeCompare(String(a.created_at || "")) ||
    String(a.id).toLowerCase().localeCompare(String(b.id).toLowerCase())
  );
}

function requireUuid(value: unknown, label: string) {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new Error("Identificativo UUID non valido: " + label + ".");
  }
  return value.toLowerCase();
}
