export function assertRegisterWorkUpdateScope({
  currentWorkspaceId,
  currentCondominiumId,
  currentSelectedCondominium,
  originalWorkspaceId,
  originalCondominiumId,
  originalSelectedCondominium,
  workId,
  payload,
}) {
  if (!workId || !originalWorkspaceId || !originalCondominiumId) {
    throw new Error("Contesto originale del lavoro incompleto: aggiornamento interrotto.");
  }
  if (String(currentWorkspaceId) !== String(originalWorkspaceId)
    || String(currentCondominiumId) !== String(originalCondominiumId)
    || currentSelectedCondominium !== originalSelectedCondominium) {
    throw new Error("Il workspace o il condominio selezionato è cambiato. Aggiornamento del lavoro interrotto.");
  }
  if (String(payload?.workspace_id) !== String(originalWorkspaceId)
    || String(payload?.condominium_id) !== String(originalCondominiumId)) {
    throw new Error("Payload fuori ambito: aggiornamento del lavoro interrotto.");
  }
  return true;
}

export async function updateRegisterWorkWithinScope(args) {
  const { client, workId, originalWorkspaceId, originalCondominiumId, payload } = args;
  if (!client || typeof client.from !== "function") {
    throw new Error("Client Supabase non disponibile: aggiornamento interrotto.");
  }
  assertRegisterWorkUpdateScope(args);
  const { data, error } = await client
    .from("condominium_works")
    .update(payload)
    .eq("id", workId)
    .eq("workspace_id", originalWorkspaceId)
    .eq("condominium_id", originalCondominiumId)
    .select("id")
    .maybeSingle();
  if (error) throw error;
  if (!data?.id || String(data.id) !== String(workId)) {
    throw new Error("Lavoro non trovato nel workspace e condominio originali: nessuna modifica eseguita.");
  }
  return data;
}
