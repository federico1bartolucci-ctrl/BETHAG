import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";

const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL is required");
const target = new URL(databaseUrl);
assert.ok(["localhost", "127.0.0.1", "::1"].includes(target.hostname), "Only disposable local PostgreSQL is allowed");
assert.equal(target.pathname, "/bethag_invoice_work_event_concurrency_test", "Refusing any database other than the dedicated CI test database");
assert.ok(!/supabase\\.co|tctcgptrsmvgajqjgnev|jhuyhlzzydcgghrzeexn/i.test(databaseUrl), "Remote Supabase URL refused");

function psql(sql) {
  return execFileSync("psql", ["-X", "--no-psqlrc", "--dbname", databaseUrl, "-v", "ON_ERROR_STOP=1", "-A", "-t"], {
    input: sql, encoding: "utf8", env: process.env, maxBuffer: 10 * 1024 * 1024,
  }).trim();
}

function psqlAsync(sql, readyMarker = null) {
  let resolveReady;
  const ready = new Promise(resolve => { resolveReady = resolve; });
  const done = new Promise((resolve, reject) => {
    const child = spawn("psql", ["-X", "--no-psqlrc", "--dbname", databaseUrl, "-v", "ON_ERROR_STOP=1", "-A", "-t"], {
      env: process.env, stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", chunk => {
      stdout += chunk;
      if (readyMarker && stdout.includes(readyMarker)) resolveReady();
    });
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    child.on("error", error => { resolveReady(); reject(error); });
    child.on("close", code => {
      resolveReady();
      code === 0 ? resolve(stdout.trim()) : reject(new Error(`psql exited ${code}: ${stderr || stdout}`));
    });
    child.stdin.end(sql);
  });
  return { ready, done };
}

const migration = await readFile(
  "supabase/rebuild/proposed-forward-migrations/20261129114000_unique_invoice_linked_work_events.sql",
  "utf8",
);

psql(`
CREATE TABLE public.condominium_work_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  condominium_id uuid NOT NULL,
  work_id uuid NOT NULL,
  event_type text NOT NULL,
  event_date date NOT NULL DEFAULT CURRENT_DATE,
  title text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  amount numeric NOT NULL DEFAULT 0,
  data jsonb NOT NULL DEFAULT '{}'::jsonb
);
`);
psql(migration);

const workspace = "11111111-1111-4111-8111-111111111111";
const otherWorkspace = "22222222-2222-4222-8222-222222222222";
const condominium = "33333333-3333-4333-8333-333333333333";
const work = "44444444-4444-4444-8444-444444444444";
const documentId = "55555555-5555-4555-8555-555555555555";
const ledgerEntryId = "66666666-6666-4666-8666-666666666666";
const eventData = JSON.stringify({ documentId, ledgerEntryId, supplierId: null });

const first = psqlAsync(`BEGIN;
INSERT INTO public.condominium_work_events(workspace_id,condominium_id,work_id,event_type,data)
VALUES ('${workspace}','${condominium}','${work}','invoice_linked','${eventData}'::jsonb)
RETURNING id;
SELECT 'BETHAG_INVOICE_EVENT_INSERTED';
SELECT pg_sleep(1);
COMMIT;`, "BETHAG_INVOICE_EVENT_INSERTED");
await first.ready;

// This is a second independent psql process/connection. Its initial lookup
// cannot see the first transaction's uncommitted event, then its INSERT blocks
// on the unique index until the first connection commits and returns 23505.
const second = psqlAsync(`SELECT id FROM public.condominium_work_events
WHERE workspace_id='${workspace}' AND work_id='${work}'
  AND event_type='invoice_linked'
  AND data @> '${eventData}'::jsonb;
SELECT 'BETHAG_INITIAL_LOOKUP_DONE';
INSERT INTO public.condominium_work_events(workspace_id,condominium_id,work_id,event_type,data)
VALUES ('${workspace}','${condominium}','${work}','invoice_linked','${eventData}'::jsonb)
RETURNING id;`, "BETHAG_INITIAL_LOOKUP_DONE");
await second.ready;

const [firstResult, secondResult] = await Promise.allSettled([first.done, second.done]);
assert.equal(firstResult.status, "fulfilled", "the first independent session must commit the event");
assert.equal(secondResult.status, "rejected", "the concurrent second insert must receive a unique conflict");
assert.match(String(secondResult.reason?.message || secondResult.reason), /duplicate key value violates unique constraint/i);

const recoveredId = psql(`SELECT id FROM public.condominium_work_events
WHERE workspace_id='${workspace}' AND work_id='${work}'
  AND event_type='invoice_linked'
  AND data @> '${eventData}'::jsonb;`);
assert.match(recoveredId, /^[0-9a-f-]{36}$/i, "the losing session must be able to re-read the exact committed event");
assert.equal(psql(`SELECT count(*) FROM public.condominium_work_events WHERE workspace_id='${workspace}' AND work_id='${work}' AND event_type='invoice_linked';`), "1");

psql(`INSERT INTO public.condominium_work_events(workspace_id,condominium_id,work_id,event_type,data)
VALUES
('${otherWorkspace}','${condominium}','${work}','invoice_linked','${eventData}'::jsonb),
('${workspace}','${condominium}','${work}','Modifica','${eventData}'::jsonb),
('${workspace}','${condominium}','${work}','invoice_linked','{"documentId":"other-document","ledgerEntryId":"other-ledger"}'::jsonb);`);
assert.equal(psql("SELECT count(*) FROM public.condominium_work_events;"), "4", "different workspace, event type or invoice key must not collide");

console.log("PASS: two independent PostgreSQL sessions cannot create duplicate invoice-linked events.");
console.log("PASS: the losing session can re-read the exact event after the unique-index conflict.");
console.log("PASS: workspace, event type and document/ledger keys remain independently scoped.");
