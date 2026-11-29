export async function ensureInvoiceLinkedWorkEvent({ findExisting, insert }) {
  if (typeof findExisting !== "function" || typeof insert !== "function") {
    throw new TypeError("Contesto di idempotenza evento fattura non valido.");
  }

  const existing = await findExisting();
  if (existing?.id) return { id: existing.id, created: false };

  const inserted = await insert();
  if (!inserted || typeof inserted !== "object") {
    throw new Error("Inserimento evento fattura senza esito verificabile.");
  }

  if (!inserted.error) {
    if (!inserted.data?.id) {
      throw new Error("Evento fattura non restituito dopo l'inserimento.");
    }
    return { id: inserted.data.id, created: true };
  }

  // The partial unique index is the cross-session arbiter. A concurrent
  // insert may win after our initial lookup; recover only if the exact
  // workspace/work/document/ledger event can then be read back.
  if (inserted.error.code !== "23505") throw inserted.error;

  const raced = await findExisting();
  if (raced?.id) return { id: raced.id, created: false };

  throw inserted.error;
}
