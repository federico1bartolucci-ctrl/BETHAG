function withPreviousPaymentEntry(query, previousId) {
  return previousId == null ? query.is("payment_entry_id", null) : query.eq("payment_entry_id", previousId);
}

/**
 * Roll back a SAL payment after work-event logging failed only if the SAL still
 * contains the state written by this payment. A concurrent payment is preserved.
 */
export async function compensateSalPaymentAfterEventFailure({
  supabase,
  workspaceId,
  progressId,
  ledgerEntryId,
  paidAmountBefore,
  paymentEntryIdBefore = null,
  paymentAmount,
}) {
  if (!supabase || typeof supabase.from !== "function" || ![workspaceId, progressId, ledgerEntryId].every((v) => typeof v === "string" && v.trim())) {
    throw new Error("Parametri compensazione pagamento SAL non validi.");
  }
  const before = Number(paidAmountBefore || 0);
  const amount = Number(paymentAmount);
  const after = before + amount;
  if (!Number.isFinite(before) || !Number.isFinite(amount) || amount <= 0 || !Number.isFinite(after)) {
    throw new Error("Importi compensazione pagamento SAL non validi.");
  }

  const { data: restored, error: rollbackError } = await supabase
    .from("condominium_work_progress")
    .update({ paid_amount: before, payment_entry_id: paymentEntryIdBefore ?? null })
    .eq("id", progressId)
    .eq("workspace_id", workspaceId)
    .eq("paid_amount", after)
    .eq("payment_entry_id", ledgerEntryId)
    .select("id")
    .maybeSingle();

  if (rollbackError) return { status: "rollback-error", error: rollbackError };
  if (!restored) return { status: "concurrent-change" };

  const { data: deleted, error: ledgerDeleteError } = await supabase
    .from("condominium_ledger_entries")
    .delete()
    .eq("id", ledgerEntryId)
    .eq("workspace_id", workspaceId)
    .select("id")
    .maybeSingle();

  if (!ledgerDeleteError && deleted) return { status: "compensated" };

  const deleteFailure = ledgerDeleteError || new Error("Movimento contabile non eliminato: nessuna riga interessata.");
  let restoreQuery = supabase
    .from("condominium_work_progress")
    .update({ paid_amount: after, payment_entry_id: ledgerEntryId })
    .eq("id", progressId)
    .eq("workspace_id", workspaceId)
    .eq("paid_amount", before);
  restoreQuery = withPreviousPaymentEntry(restoreQuery, paymentEntryIdBefore);
  const { data: paymentRestored, error: restoreError } = await restoreQuery.select("id").maybeSingle();
  if (restoreError || !paymentRestored) {
    return {
      status: "rollback-incomplete",
      deleteError: deleteFailure,
      restoreError: restoreError || new Error("Ripristino SAL non riuscito: stato cambiato concorrente."),
    };
  }
  return { status: "ledger-delete-failed", error: deleteFailure };
}


const SAL_PAYMENT_WORK_EVENT_TYPE = "Pagamento SAL";

function isDefinitiveSalWorkEventRejection(error) {
  if (!error || typeof error !== "object") return false;
  const code = typeof error.code === "string" ? error.code : "";
  // A unique conflict may mean the event already committed; reconcile it first.
  if (code === "23505" || code === "PGRST116" || code.startsWith("08")) return false;
  if (["22", "23", "28", "40", "42"].includes(code.slice(0, 2))) return true;
  const status = Number(error.status);
  return Number.isInteger(status) && status >= 400 && status < 500 && status !== 409 && status !== 429;
}

/**
 * Insert a SAL payment work event and reconcile transport-ambiguous outcomes.
 * A lost HTTP response must not trigger destructive compensation when PostgreSQL
 * may already have committed the event. The ledger entry ID is the stable
 * reconciliation marker for this payment attempt.
 */
export async function insertSalPaymentWorkEventWithOutcome({
  supabase,
  workspaceId,
  condominiumId,
  workId,
  ledgerEntryId,
  title,
  description,
  amount,
}) {
  if (
    !supabase || typeof supabase.from !== "function" ||
    ![workspaceId, condominiumId, workId, ledgerEntryId].every((value) => typeof value === "string" && value.trim()) ||
    typeof title !== "string" || !title.trim() ||
    typeof description !== "string" || !description.trim() ||
    !Number.isFinite(amount) || amount <= 0
  ) {
    throw new TypeError("Parametri evento pagamento SAL non validi.");
  }

  const marker = { source: "BETHAG", salPaymentLedgerEntryId: ledgerEntryId };
  let insertError = null;
  try {
    const { data, error } = await supabase
      .from("condominium_work_events")
      .insert({
        workspace_id: workspaceId,
        condominium_id: condominiumId,
        work_id: workId,
        event_type: SAL_PAYMENT_WORK_EVENT_TYPE,
        title,
        description,
        amount,
        data: marker,
      })
      .select("id")
      .single();

    if (!error && data?.id) return { status: "persisted", eventId: data.id };
    insertError = error || new Error("Inserimento evento SAL senza conferma della riga.");
  } catch (error) {
    insertError = error;
  }

  let reconciliation;
  try {
    reconciliation = await supabase
      .from("condominium_work_events")
      .select("id")
      .eq("workspace_id", workspaceId)
      .eq("condominium_id", condominiumId)
      .eq("work_id", workId)
      .eq("event_type", SAL_PAYMENT_WORK_EVENT_TYPE)
      .contains("data", { salPaymentLedgerEntryId: ledgerEntryId })
      .maybeSingle();
  } catch (error) {
    return { status: "unknown", error: insertError, reconciliationError: error };
  }

  if (reconciliation?.error) {
    return { status: "unknown", error: insertError, reconciliationError: reconciliation.error };
  }
  if (reconciliation?.data?.id) {
    return { status: "persisted", eventId: reconciliation.data.id, reconciled: true };
  }
  if (isDefinitiveSalWorkEventRejection(insertError)) {
    return { status: "rejected", error: insertError };
  }

  // No visible row after a transport failure is not proof that the original
  // request did not commit. Preserve the payment and require manual verification.
  return { status: "unknown", error: insertError };
}
