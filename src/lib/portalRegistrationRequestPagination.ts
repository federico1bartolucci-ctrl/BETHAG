export async function loadPortalRegistrationRequests(client: any, workspaceId: string) {
  if (!workspaceId) return [];
  const statusFilter = ["pending", "email_mismatch"];
  const [visibleCondominiums, assigned, unassigned] = await Promise.all([
    // RLS limits this lookup to workspaces the administrator can manage. Read
    // all visible active condominium names so a duplicate name in another
    // managed workspace cannot make an unassigned request appear in both.
    loadPages(() => client
      .from("condominiums")
      .select("workspace_id,name")
      .is("archived_at", null)),
    loadPages(() => client
      .from("portal_registration_requests")
      .select("*")
      .eq("workspace_id", workspaceId)
      .in("status", statusFilter)),
    // RLS permits unassigned requests matching any workspace the user can manage.
    // Narrow them to names in the currently selected workspace; duplicate names
    // remain visible in each matching workspace for deliberate manual resolution.
    loadPages(() => client
      .from("portal_registration_requests")
      .select("*")
      .is("workspace_id", null)
      .in("status", statusFilter)),
  ]);

  const workspaceIdsByCondominiumName = new Map<string, Set<string>>();
  for (const row of visibleCondominiums) {
    const name = normalizeCondominiumName(row?.name);
    const condominiumWorkspaceId = typeof row?.workspace_id === "string" ? row.workspace_id : "";
    if (!name || !condominiumWorkspaceId) continue;
    const workspaceIds = workspaceIdsByCondominiumName.get(name) ?? new Set<string>();
    workspaceIds.add(condominiumWorkspaceId);
    workspaceIdsByCondominiumName.set(name, workspaceIds);
  }
  const scopedUnassigned = unassigned.filter((row) => {
    const name = normalizeCondominiumName(row?.condominium_name);
    const workspaceIds = workspaceIdsByCondominiumName.get(name);
    // Ambiguous names across managed workspaces fail closed instead of exposing
    // the same unassigned personal request in multiple workspace panels.
    return workspaceIds?.size === 1 && workspaceIds.has(workspaceId);
  });

  // The assigned and unassigned queries have independent database snapshots.
  // A concurrent workspace_id reassignment can therefore return the same request
  // in both result sets. Prefer the selected-workspace assigned row and dedupe by ID.
  const uniqueRequests = new Map<string, any>();
  for (const row of assigned) {
    uniqueRequests.set(requestIdKey(row), row);
  }
  for (const row of scopedUnassigned) {
    const key = requestIdKey(row);
    if (!uniqueRequests.has(key)) uniqueRequests.set(key, row);
  }

  return [...uniqueRequests.values()]
    .sort((a, b) =>
      String(b.created_at || "").localeCompare(String(a.created_at || "")) ||
      compareIds(a.id, b.id)
    );
}

function requestIdKey(row: any) {
  const id = validateCursor(row);
  return String(typeof id) + ":" + String(id).toLowerCase();
}

function normalizeCondominiumName(value: unknown) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function compareIds(left: string | number, right: string | number) {
  if (typeof left === "number" && typeof right === "number") return left - right;
  const a = String(left);
  const b = String(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateCursor(row: any) {
  const id = row?.id;
  if ((typeof id !== "string" && typeof id !== "number") ||
      !String(id).trim() ||
      (typeof id === "string" && !/^[A-Za-z0-9_-]+$/.test(id)) ||
      (typeof id === "number" && !Number.isSafeInteger(id))) {
    throw new Error("Cursore richieste portale non valido.");
  }
  return id;
}

async function loadPages(queryFactory: () => any) {
  const rows: any[] = [];
  const seenIds = new Set<string>();
  let cursor: string | number | null = null;

  for (;;) {
    let query = queryFactory().order("id", { ascending: true });
    if (cursor !== null) query = query.gt("id", cursor);

    const { data, error } = await query.range(0, 999);
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error("Pagina richieste portale non valida.");

    const page = data;
    for (const row of page) {
      const id = validateCursor(row);
      const key = typeof id + ":" + String(id);
      if (seenIds.has(key)) throw new Error("La paginazione delle richieste portale ha restituito un ID duplicato.");
      seenIds.add(key);
      rows.push(row);
    }

    if (page.length < 1000) break;

    const nextCursor = validateCursor(page[page.length - 1]);
    if (cursor !== null && compareIds(nextCursor, cursor) <= 0) {
      throw new Error("Il cursore delle richieste portale non avanza.");
    }
    cursor = nextCursor;
  }

  return rows;
}


export type PortalRegistrationRequestSnapshot<T = any> = {
  workspaceId: string;
  rows: T[];
};

export function getPortalRegistrationRequestsForWorkspace<T>(
  snapshot: PortalRegistrationRequestSnapshot<T> | null,
  workspaceId: string | null | undefined,
  isAdmin: boolean,
): T[] {
  if (!isAdmin || !workspaceId || snapshot?.workspaceId !== workspaceId || !Array.isArray(snapshot.rows)) {
    return [];
  }
  return snapshot.rows;
}

export function startPortalRegistrationRequestLoad<T>({
  workspaceId,
  load,
  onSnapshot,
  onError,
}: {
  workspaceId: string;
  load: () => Promise<T[]>;
  onSnapshot: (snapshot: PortalRegistrationRequestSnapshot<T> | null) => void;
  onError?: (error: unknown) => void;
}) {
  let cancelled = false;
  onSnapshot({ workspaceId, rows: [] });

  const promise = Promise.resolve()
    .then(load)
    .then((rows) => {
      if (!Array.isArray(rows)) throw new Error("Pagina richieste portale non valida.");
      if (!cancelled) onSnapshot({ workspaceId, rows });
    })
    .catch((error) => {
      if (!cancelled) {
        onSnapshot({ workspaceId, rows: [] });
        onError?.(error);
      }
    });

  return {
    promise,
    cancel() {
      cancelled = true;
    },
  };
}
