export async function loadCondominiumUnitsForLookup(
  client: any,
  condominiumId: string | string[],
  columns = "id, unit_code, building_code, lifecycle_status",
  workspaceId: string
) {
  if (!workspaceId) throw new Error("Workspace obbligatorio per la ricerca delle unità.");
  if (!condominiumId || (Array.isArray(condominiumId) && !condominiumId.length)) return [];
  const rows: any[] = [];
  for (let offset = 0; ; offset += 1000) {
    let query = client.from("condominium_units").select(columns);
    if (Array.isArray(condominiumId)) query = query.in("condominium_id", condominiumId);
    else query = query.eq("condominium_id", condominiumId);
    query = query.eq("workspace_id", workspaceId);
    const { data, error } = await query.order("id", { ascending: true }).range(offset, offset + 999);
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error("Pagina unità non valida: risposta senza array di righe.");
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return rows;
}
