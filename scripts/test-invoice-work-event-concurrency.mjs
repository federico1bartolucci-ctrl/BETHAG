import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { ensureInvoiceLinkedWorkEvent } from "../src/lib/invoiceWorkEventRecovery.mjs";

const migrationPath = "supabase/rebuild/proposed-forward-migrations/20261129114000_unique_invoice_linked_work_events.sql";
const migrationSql = await readFile(migrationPath, "utf8");
const backendSource = await readFile("src/lib/bethagBackend.ts", "utf8");
const packageJson = JSON.parse(await readFile("package.json", "utf8"));

assert.ok(migrationPath.includes("proposed-forward-migrations"), "the unique index must remain outside the frozen canonical migration chain");
assert.equal(
  (packageJson.scripts.test.match(/test-invoice-work-event-concurrency\.mjs/g) || []).length,
  1,
  "the invoice work-event concurrency regression must be registered exactly once in npm test",
);
assert.ok(
  backendSource.includes('import { ensureInvoiceLinkedWorkEvent } from "./invoiceWorkEventRecovery.mjs";'),
  "production invoice confirmation must use the tested idempotency helper",
);

const confirmStart = backendSource.indexOf("export async function confirmCondominiumInvoice(");
const confirmEnd = backendSource.indexOf("export async function updateCondominiumRequestStatus(", confirmStart);
assert.ok(confirmStart >= 0 && confirmEnd > confirmStart, "invoice confirmation handler must exist");
const confirmBody = backendSource.slice(confirmStart, confirmEnd);
const eventStart = confirmBody.indexOf("await ensureInvoiceLinkedWorkEvent(");
assert.ok(eventStart >= 0, "invoice confirmation must use the atomic event recovery helper");
const eventEnd = confirmBody.indexOf("\n    }", eventStart);
const eventBlock = confirmBody.slice(eventStart, eventEnd);
assert.ok(eventBlock.includes('.eq("workspace_id", workspaceId)'), "event lookup must be workspace-scoped");
assert.ok(eventBlock.includes('.eq("work_id", workId)'), "event lookup must be work-scoped");
assert.ok(eventBlock.includes('.eq("event_type", "invoice_linked")'), "event lookup must be event-type scoped");
assert.ok(eventBlock.includes('.contains("data", { documentId: document.id, ledgerEntryId })'), "event lookup must use the document/ledger idempotency key");
assert.ok(eventBlock.includes('.select("id")'), "event lookup and insert must select a returned event ID");
assert.ok(!eventBlock.includes("existingWorkIds"), "event recovery must not depend on whether the document link already exists");
assert.match(confirmBody, /if \(workId\) \{[\s\S]*?ensureInvoiceLinkedWorkEvent\(/, "a pre-existing work-document link must not suppress event recovery");

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

// Sequential recovery: a persisted work link may outlive a failed event insert.
// A later confirmation must create the missing event, and a subsequent retry
// must reuse it rather than creating another audit row.
{
  let event = null;
  let insertAttempts = 0;
  const operations = {
    findExisting: async () => event,
    insert: async () => {
      insertAttempts += 1;
      if (insertAttempts === 1) return { data: null, error: { code: "XX000", message: "temporary event insert failure" } };
      event = { id: "invoice-event-1" };
      return { data: event, error: null };
    },
  };

  await assert.rejects(ensureInvoiceLinkedWorkEvent(operations), (error) => error?.message === "temporary event insert failure");
  assert.equal(event, null);
  const recovered = await ensureInvoiceLinkedWorkEvent(operations);
  assert.deepEqual(recovered, { id: "invoice-event-1", created: true });
  const repeated = await ensureInvoiceLinkedWorkEvent(operations);
  assert.deepEqual(repeated, { id: "invoice-event-1", created: false });
  assert.equal(insertAttempts, 2);
}

// Application-level interleaving simulation: both callers observe no event.
// The mock arbitrates one insert winner and verifies that the loser re-reads it.
// This is not a test with two independent PostgreSQL sessions.
{
  let event = null;
  let lookupCount = 0;
  const lookupGate = deferred();
  let insertCount = 0;
  const insertGate = deferred();

  const operations = {
    findExisting: async () => {
      if (lookupCount < 2) {
        lookupCount += 1;
        if (lookupCount === 2) lookupGate.resolve();
        await lookupGate.promise;
        return null;
      }
      return event;
    },
    insert: async () => {
      insertCount += 1;
      if (insertCount === 2) insertGate.resolve();
      await insertGate.promise;
      if (event) return { data: null, error: { code: "23505", message: "duplicate invoice-linked event" } };
      event = { id: "invoice-event-race" };
      return { data: event, error: null };
    },
  };

  const results = await Promise.all([
    ensureInvoiceLinkedWorkEvent(operations),
    ensureInvoiceLinkedWorkEvent(operations),
  ]);
  assert.equal(insertCount, 2, "both sessions must reach the insert after observing an empty lookup");
  assert.equal(results[0].id, "invoice-event-race");
  assert.equal(results[1].id, "invoice-event-race");
  assert.equal(results.filter((result) => result.created).length, 1);
  assert.equal(results.filter((result) => !result.created).length, 1);
  assert.equal(event.id, "invoice-event-race");
}

// A different unique violation must not be hidden if the exact event cannot
// be read back after the conflict.
{
  const conflict = { code: "23505", message: "unrelated unique violation" };
  await assert.rejects(
    ensureInvoiceLinkedWorkEvent({
      findExisting: async () => null,
      insert: async () => ({ data: null, error: conflict }),
    }),
    (error) => error === conflict,
  );
}

// Exercise the actual proposed PostgreSQL index in PGlite. This verifies
// uniqueness and fail-closed duplicate preflight, but PGlite's single DB
// instance does not establish a two-independent-session concurrency test.
const createTableSql = `
  CREATE TABLE public.condominium_work_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    workspace_id text NOT NULL,
    work_id text NOT NULL,
    event_type text NOT NULL,
    data jsonb NOT NULL DEFAULT '{}'::jsonb
  );
`;

{
  const db = new PGlite();
  try {
    await db.exec(createTableSql);
    await db.exec(migrationSql);

    const insertSql = `
      INSERT INTO public.condominium_work_events (workspace_id, work_id, event_type, data)
      VALUES ($1, $2, $3, $4::jsonb)
      RETURNING id
    `;
    const key = JSON.stringify({ documentId: "document-1", ledgerEntryId: "ledger-1" });
    const duplicateAttempts = await Promise.allSettled([
      db.query(insertSql, ["workspace-1", "work-1", "invoice_linked", key]),
      db.query(insertSql, ["workspace-1", "work-1", "invoice_linked", key]),
    ]);
    assert.equal(duplicateAttempts.filter((result) => result.status === "fulfilled").length, 1,
      "the database unique index must allow only one invoice-linked event for the same key");
    assert.equal(duplicateAttempts.filter((result) => result.status === "rejected").length, 1);

    await db.query(insertSql, ["workspace-1", "work-2", "invoice_linked", key]);
    await db.query(insertSql, ["workspace-2", "work-1", "invoice_linked", key]);
    const otherLedgerKey = JSON.stringify({ documentId: "document-1", ledgerEntryId: "ledger-2" });
    await db.query(insertSql, ["workspace-1", "work-1", "invoice_linked", otherLedgerKey]);
    await db.query(insertSql, ["workspace-1", "work-1", "other_event", key]);
    const count = await db.query(`
      SELECT count(*)::int AS count
      FROM public.condominium_work_events
      WHERE event_type = 'invoice_linked'
        AND data ->> 'documentId' = 'document-1'
        AND data ->> 'ledgerEntryId' = 'ledger-1'
    `);
    assert.equal(Number(count.rows[0].count), 3,
      "the index must scope uniqueness to workspace, work, document and ledger movement");
  } finally {
    await db.close();
  }
}

{
  const db = new PGlite();
  try {
    await db.exec(createTableSql);
    const insertSql = `
      INSERT INTO public.condominium_work_events (workspace_id, work_id, event_type, data)
      VALUES ('workspace-1', 'work-1', 'invoice_linked',
        '{"documentId":"document-1","ledgerEntryId":"ledger-1"}'::jsonb)
    `;
    await db.exec(insertSql);
    await db.exec(insertSql);
    await assert.rejects(db.exec(migrationSql), /duplicate key|unique/i,
      "migration must refuse to hide or delete pre-existing duplicate audit events");
  } finally {
    await db.close();
  }
}

console.log("Invoice-linked work-event recovery, interleaving simulation and unique-index regression: PASS");
