export async function updateSupplierWithinScope({
  client,
  currentWorkspaceId,
  currentCondominiumId,
  currentSelectedCondominium,
  originalWorkspaceId,
  originalCondominiumId,
  originalSelectedCondominium,
  supplierId,
  payload,
}) {
  if (!client || !supplierId || !originalWorkspaceId || !originalCondominiumId) {
    throw new Error("Contesto originale del fornitore incompleto: aggiornamento interrotto.");
  }

  if (String(currentWorkspaceId) !== String(originalWorkspaceId)
    || String(currentCondominiumId) !== String(originalCondominiumId)
    || currentSelectedCondominium !== originalSelectedCondominium) {
    throw new Error("Il workspace o il condominio selezionato è cambiato. Aggiornamento del fornitore interrotto.");
  }

  if (String(payload?.workspace_id) !== String(originalWorkspaceId)
    || String(payload?.condominium_id) !== String(originalCondominiumId)) {
    throw new Error("Payload fuori ambito: aggiornamento del fornitore interrotto.");
  }

  const { data, error } = await client
    .from("condominium_suppliers")
    .update(payload)
    .eq("id", supplierId)
    .eq("workspace_id", originalWorkspaceId)
    .eq("condominium_id", originalCondominiumId)
    .select("id")
    .maybeSingle();

  if (error) throw error;
  if (!data?.id || String(data.id) !== String(supplierId)) {
    throw new Error("Fornitore non trovato nel workspace e condominio originali: nessuna modifica eseguita.");
  }
  return data;
}
