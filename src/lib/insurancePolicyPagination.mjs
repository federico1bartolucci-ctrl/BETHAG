export async function loadInsurancePolicies(client, workspaceId, condominiumId) {
  if (!client || typeof client.from !== "function") throw new Error("Client Supabase non disponibile.");
  if (!workspaceId || !condominiumId) throw new Error("Workspace e condominio sono obbligatori per caricare le polizze.");
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await client
      .from("condominium_insurance_policies")
      .select("*")
      .eq("workspace_id", workspaceId)
      .eq("condominium_id", condominiumId)
      .order("end_date", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + 999);
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error("Risposta polizze non valida.");
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return rows;
}
