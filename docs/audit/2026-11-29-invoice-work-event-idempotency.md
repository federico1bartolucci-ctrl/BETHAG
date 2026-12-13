# Invoice-linked work-event concurrency and idempotency

Date: 13 December 2026

## Finding

Invoice confirmation creates a ledger entry, a work-document link and an `invoice_linked` work-history event. The previous event flow used lookup-then-insert and only attempted the event insert when the work-document link was newly created.

Two failure modes remained:

1. If an earlier attempt persisted the work-document link but failed before writing the event, a retry skipped the event permanently.
2. Two administrators confirming the same invoice concurrently could both observe no event and insert duplicate audit rows because the schema had no unique idempotency constraint.

The outgoing ledger-entry unique key does not protect the separate work-event table.

## Correction

- Add a partial unique index over workspace, work, document ID and ledger-entry ID for valid `invoice_linked` events.
- Keep the proposed index outside the frozen canonical migration directory; do not apply it automatically.
- Use `ensureInvoiceLinkedWorkEvent()` to look up the exact event, insert when absent, and on PostgreSQL `23505` re-read the exact event.
- Treat a losing concurrent insert as success only when the exact event can be read back; propagate unrelated unique violations and lookup failures.
- Attempt event recovery whenever `workId` exists, independently of whether the work-document link was inserted during the current attempt.
- Preserve current-main invoice supplier matching, amount/date validation, ledger behavior and work-document-link handling.
- Do not delete or silently deduplicate pre-existing audit events. The proposed index fails closed if duplicates exist.

## Regression coverage

- `scripts/test-invoice-work-event-concurrency.mjs`: sequential recovery, repeated retry, simulated two-session race, unrelated unique violation, PGlite index enforcement, different work IDs and event types, and fail-closed behavior with pre-existing duplicates.
- `scripts/test-postgres-invoice-work-event-concurrency.mjs`: real PostgreSQL 17 two-session concurrency test using a dedicated local CI database only.
- The PGlite test is registered exactly once in `npm test`; the PostgreSQL test is wired into the Build workflow.

## Integration

This change has been rebuilt directly on current `main` after PR #781 was integrated as `b10dd5e68094a5fa0ab21688f486a9afdf72e78b`. The backend handler was reconstructed from current `main`, then only the invoice work-event helper import and event recovery block were applied. No unrelated supplier-matching or invoice-validation changes are included.

The proposed unique index remains in `supabase/rebuild/proposed-forward-migrations`, outside the canonical migration chain. No migration has been applied. A read-only duplicate preflight and explicit reconciliation are required before any future cutover approval.

## Safety

No QA or Production database/Storage access or writes, no live Supabase/R2 calls, no secrets changes, deployment, reset or manual workflow dispatch. Authenticated Final QA APP-01..APP-15 remains a separate release gate.
