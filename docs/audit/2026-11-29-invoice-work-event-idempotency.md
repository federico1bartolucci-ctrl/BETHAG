# Invoice-linked work-event idempotency

Date: 2026-11-29

## Failure being addressed

Invoice confirmation can persist the work-document relationship and then fail before the corresponding `invoice_linked` event is inserted. A retry must recover the missing event even when the relationship already exists. Two concurrent sessions can also both observe no event before attempting insertion.

## Correction

- The application uses `ensureInvoiceLinkedWorkEvent` to read the exact event, insert it when absent, and recover only from a unique-key conflict followed by a successful exact re-read.
- The proposed forward migration adds a partial unique index on workspace, work, document ID and ledger-entry ID for `invoice_linked` events.
- The migration remains outside the frozen canonical migration chain. Existing duplicates are not deleted automatically; index creation must fail closed until any duplicates are reconciled explicitly.

## Regression coverage

- The application regression covers a failed event insert followed by recovery, idempotent retry, concurrent insert arbitration at the helper boundary, and unrelated unique violations.
- A separate PostgreSQL 17 test uses two independent `psql` connections. The first holds an uncommitted event while the second performs its initial lookup and attempts the same insert. The unique index blocks the second insert until the first commits; the second then receives a unique conflict and can read back the exact committed event.
- The PostgreSQL test also verifies that a different workspace, event type, or document/ledger key does not collide.

## Safety boundaries

The test accepts only the dedicated local CI database `bethag_invoice_work_event_concurrency_test` and rejects remote Supabase hosts. No QA or Production database is accessed. No historical canonical migration is modified.
