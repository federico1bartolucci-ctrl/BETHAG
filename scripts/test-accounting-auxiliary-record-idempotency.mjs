import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { insertAccountingAuxiliaryRecord } from "../src/lib/accountingAuxiliarySave.mjs";

function storageMock() {
  const values = new Map();
  return {
    values,
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
}
const tables = [
  ["condominium_funds", { name: "Fondo facciata", purpose: "Lavori", target_amount: 12000, allocated_amount: 4000, used_amount: 1000, active: true, notes: "" }],
  ["condominium_tax_obligations", { title: "F24", category: "Fiscale", due_date: "2026-12-20", amount: null, status: "Da pagare", notes: "" }],
  ["condominium_legal_cases", { title: "Contenzioso", counterpart: "Fornitore", status: "Aperta", opened_date: "2026-12-01", closed_date: null, notes: "" }],
];
for (const [table, fields] of tables) {
  const storage = storageMock();
  const pending = {};
  const rows = new Map();
  const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  let writeCount = 0;
  let loseFirstResponse = true;
  const client = {
    auth: { async getSession() { return { data: { session: { user: { id: "user-1" } } }, error: null }; } },
    from(name) {
      assert.equal(name, table);
      let insertRow = null, readId = null, workspace = null, condominium = null;
      const query = {
        insert(row) { insertRow = row; return query; },
        select() { return query; },
        eq(column, value) { if (column === "id") readId = value; if (column === "workspace_id") workspace = value; if (column === "condominium_id") condominium = value; return query; },
        async maybeSingle() {
          if (insertRow) {
            writeCount++;
            if (loseFirstResponse) {
              loseFirstResponse = false;
              rows.set(insertRow.id, { ...insertRow });
              return { data: null, error: Object.assign(new Error("response lost after commit"), { status: 408 }) };
            }
            return { data: null, error: { code: "23505" } };
          }
          const row = rows.get(readId);
          if (writeCount === 1) return { data: null, error: null }; // first reconciliation read is temporarily stale
          return { data: row && row.workspace_id === workspace && row.condominium_id === condominium ? { ...row } : null, error: null };
        },
      };
      return query;
    },
  };
  const payload = { workspace_id: "workspace-1", condominium_id: "condominium-1", ...fields };
  await assert.rejects(() => insertAccountingAuxiliaryRecord({ client, table, workspaceId: "workspace-1", condominiumId: "condominium-1", payload, pending, storage, createId: () => id }), error => error.code === "ACCOUNTING_AUXILIARY_OUTCOME_UNKNOWN");
  assert.equal(rows.size, 1, table + " must have committed exactly one row before the lost response");
  const result = await insertAccountingAuxiliaryRecord({ client, table, workspaceId: "workspace-1", condominiumId: "condominium-1", payload, pending, storage, createId: () => { throw new Error("retry must reuse the persisted UUID"); } });
  assert.equal(result.status, "persisted");
  assert.equal(result.reconciled, true);
  assert.equal(rows.size, 1, table + " retry must not create a duplicate");
  assert.equal(writeCount, 2);
  assert.equal(storage.values.size, 0, "confirmed write must clear the pending token");
}
const changedStorage = storageMock();
const changedPending = {};
const base = { workspace_id: "workspace-1", condominium_id: "condominium-1", name: "Fondo", purpose: "", target_amount: 100, allocated_amount: 0, used_amount: 0, active: true, notes: "" };
await assert.rejects(() => insertAccountingAuxiliaryRecord({
  client: { auth: { async getSession() { return { data: { session: { user: { id: "user-1" } } }, error: null }; } }, from() { throw new Error("writer must not run"); } },
  table: "condominium_funds", workspaceId: "workspace-1", condominiumId: "condominium-1", payload: base,
  pending: changedPending, storage: changedStorage, createId: () => "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
}), error => error.code === "ACCOUNTING_AUXILIARY_OUTCOME_UNKNOWN");
await assert.rejects(() => insertAccountingAuxiliaryRecord({
  client: { auth: { async getSession() { return { data: { session: { user: { id: "user-1" } } }, error: null }; } }, from() { throw new Error("writer must not run"); } },
  table: "condominium_funds", workspaceId: "workspace-1", condominiumId: "condominium-1",
  payload: { ...base, target_amount: 101 }, pending: changedPending, storage: changedStorage,
}), error => error.code === "ACCOUNTING_AUXILIARY_PENDING_DIFFERENT_PAYLOAD");
const source = await readFile(new URL("../src/AccountingPage.tsx", import.meta.url), "utf8");
for (const [name, table] of [["saveFund", "condominium_funds"], ["saveTax", "condominium_tax_obligations"], ["saveCase", "condominium_legal_cases"]]) {
  const start = source.indexOf("async function " + name);
  const end = source.indexOf("\n  async function ", start + 1);
  assert.ok(start >= 0 && end > start, name + " handler must exist");
  const body = source.slice(start, end);
  assert.ok(body.includes("insertAccountingAuxiliaryRecord"), name + " must use the idempotent insert helper");
  assert.ok(!body.includes(".insert(payload)"), name + " must not retain an unguarded insert");
}

// Two simultaneous submissions in the same tab must share one in-flight insert and one UUID.
{
  const storage = storageMock();
  const pending = {};
  const rows = new Map();
  const id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  let createIdCalls = 0;
  let writeCount = 0;
  let releaseWrite;
  let notifyWriteStarted;
  const writeGate = new Promise(resolve => { releaseWrite = resolve; });
  const writeStarted = new Promise(resolve => { notifyWriteStarted = resolve; });
  const payload = {
    workspace_id: "workspace-1",
    condominium_id: "condominium-1",
    name: "Fondo comune",
    purpose: "Manutenzione",
    target_amount: 500,
    allocated_amount: 0,
    used_amount: 0,
    active: true,
    notes: "",
  };
  const client = {
    auth: { async getSession() { return { data: { session: { user: { id: "user-concurrent" } } }, error: null }; } },
    from(table) {
      assert.equal(table, "condominium_funds");
      let insertRow = null, readId = null, workspace = null, condominium = null;
      const query = {
        insert(row) { insertRow = row; return query; },
        select() { return query; },
        eq(column, value) {
          if (column === "id") readId = value;
          if (column === "workspace_id") workspace = value;
          if (column === "condominium_id") condominium = value;
          return query;
        },
        async maybeSingle() {
          if (insertRow) {
            writeCount += 1;
            rows.set(insertRow.id, { ...insertRow });
            notifyWriteStarted();
            await writeGate;
            return { data: { ...insertRow }, error: null };
          }
          const row = rows.get(readId);
          return { data: row && row.workspace_id === workspace && row.condominium_id === condominium ? { ...row } : null, error: null };
        },
      };
      return query;
    },
  };
  const args = {
    client,
    table: "condominium_funds",
    workspaceId: "workspace-1",
    condominiumId: "condominium-1",
    payload,
    pending,
    storage,
    createId: () => { createIdCalls += 1; return id; },
  };
  const first = insertAccountingAuxiliaryRecord(args);
  await writeStarted;
  const second = insertAccountingAuxiliaryRecord(args);
  releaseWrite();
  const results = await Promise.all([first, second]);
  assert.equal(results[0].status, "persisted");
  assert.equal(results[1].status, "persisted");
  assert.equal(writeCount, 1, "concurrent submissions must issue only one database insert");
  assert.equal(createIdCalls, 1, "concurrent submissions must allocate only one stable UUID");
  assert.equal(rows.size, 1, "concurrent submissions must persist exactly one row");
  assert.equal(storage.values.size, 0, "confirmed concurrent save must clear the pending token");
}

console.log("PASS Accounting auxiliary-record idempotency: funds, tax obligations and legal cases reconcile commit/lost-response retries without duplicate rows.");
