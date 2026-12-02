export async function loadExistingWorkProgress({ client, workspaceId, workId, progressNo }) {
  if (!client || !workspaceId || !workId) {
    throw new Error("Contesto del SAL incompleto: lettura interrotta.");
  }

  const normalizedProgressNo = Number(progressNo);
  if (!Number.isInteger(normalizedProgressNo) || normalizedProgressNo < 1) {
    throw new Error("Numero SAL non valido: lettura interrotta.");
  }

  const { data, error } = await client
    .from("condominium_work_progress")
    .select("id,ledger_entry_id,amount,paid_amount,progress_date,title,notes")
    .eq("workspace_id", workspaceId)
    .eq("work_id", workId)
    .eq("progress_no", normalizedProgressNo)
    .maybeSingle();

  if (error) throw error;
  return data ?? null;
}
