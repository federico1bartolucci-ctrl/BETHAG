-- Enforce one invoice-linked work event per workspace/work/document/ledger movement.
-- Proposed forward migration: deliberately outside the frozen canonical migration chain.
-- Existing duplicate audit events are not deleted automatically. If any exist,
-- index creation fails and they must be reconciled explicitly before cutover.

CREATE UNIQUE INDEX IF NOT EXISTS condominium_work_events_invoice_linked_document_ledger_uidx
ON public.condominium_work_events (
  workspace_id,
  work_id,
  (data ->> 'documentId'),
  (data ->> 'ledgerEntryId')
)
WHERE event_type = 'invoice_linked'
  AND jsonb_typeof(data -> 'documentId') = 'string'
  AND NULLIF(btrim(data ->> 'documentId'), '') IS NOT NULL
  AND jsonb_typeof(data -> 'ledgerEntryId') = 'string'
  AND NULLIF(btrim(data ->> 'ledgerEntryId'), '') IS NOT NULL;
