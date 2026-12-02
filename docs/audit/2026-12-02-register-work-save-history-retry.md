# Register work-save retry reconciliation

## Audit finding

The active Register `saveWork()` path writes `condominium_works` and then inserts a separate `condominium_work_events` history row. If the work insert/update commits but its HTTP response is lost, the client can report a failed save without knowing the persisted row ID. If the history insert fails after a successful create, the old catch path also left the form retryable; a second create could create another work row. A lost history-insert response could similarly make a blind retry duplicate the history event.

This is distinct from #708, which handles invoice-linked events, and from #680, which handles original condominium scope and zero-row updates.

## Correction

- Generate one stable work UUID for a new-work save attempt and one stable history-event UUID.
- Keep the pending identities and a canonical payload fingerprint in the Register component while the operation outcome is uncertain.
- Reconcile an ambiguous work write by reading the exact work UUID and verifying the saved payload before continuing.
- Reconcile an ambiguous history write by reading the exact event UUID and verifying workspace, condominium, work, event type, date, title, description, amount and request marker.
- Reuse the same IDs on retries; reject changed payloads while the previous outcome is uncertain.
- Preserve the original event date across retries, including a retry after midnight.
- Surface a history-write partial outcome separately from a work-write failure.
- Return audit-log insert errors and report them after the work and history are confirmed.

No SQL migration or canonical migration change is required. The work and history writes remain separate requests; this change makes their retries idempotent and reports a missing history event explicitly, but does not turn them into one PostgreSQL transaction.

## Regression

`scripts/test-work-save-history-retry.mjs` is registered exactly once in `npm test`.

It verifies:
- baseline reproduction: the old create-then-history flow produces a second work ID on blind retry after a history failure;
- work insert committed but response lost, followed by exact-ID read-back;
- history insert committed but response lost, followed by exact-ID read-back;
- work saved but history insert not committed, then retry with the same work/event IDs;
- no second work row or history event on retry;
- changed payload rejection while a save is unresolved;
- event-date stability across midnight.

## Remaining limitation

The pending request map is held in the mounted Register component. A full page reload discards that in-memory identity. The persisted work row will be visible after reload if its insert committed, and the history event is queryable by its persisted ID, but this implementation does not provide cross-tab or post-reload request-token durability. A server-side transactional RPC would be the stronger long-term design.

## Safety

- Branch based on current main `2f5a69e11c9ce346542a2a75d195ab294e62e11f`.
- No QA or Production database/Storage access or writes.
- No canonical migration changes.
- No merge, deploy, reset or manual workflow dispatch.
