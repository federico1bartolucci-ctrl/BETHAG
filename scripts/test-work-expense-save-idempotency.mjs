import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  clearWorkExpenseRequest,
  getOrCreateWorkExpenseRequest,
  insertWorkExpenseWithOutcome,
} from "../src/lib/workExpenseSave.mjs";

const source = await readFile(new URL("../src/RegisterPage.tsx", import.meta.url), "utf8");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const start = source.indexOf("async function saveWorkExpense");
const end = source.indexOf("async function openWorkHistory", start);
assert.notEqual(start, -1);
assert.ok(end > start);
const handler = source.slice(start, end);

assert.ok(source.includes('import { getOrCreateWorkExpenseRequest, clearWorkExpenseRequest, insertWorkExpenseWithOutcome } from "./lib/workExpenseSave.mjs";'));
assert.ok(source.includes("pendingWorkExpenseRequests=useRef"));
assert.ok(handler.includes("const pendingRequest=pendingWorkExpenseRequests.current[requestKey]") && handler.includes("expenseForm.entry_date||pendingRequest?.entryDate||localISODate()"), "retry must preserve the first local date across midnight");
assert.ok(handler.includes("getOrCreateWorkExpenseRequest"));
assert.ok(handler.includes("insertWorkExpenseWithOutcome"));
assert.ok(handler.includes('.eq("id",request.id)'));
assert.ok(handler.includes('.eq("workspace_id",workspaceId)'));
assert.ok(handler.includes('.eq("condominium_id",dbId)'));
assert.ok(handler.includes("work_expense_request_id:request.id"));
assert.ok(handler.includes("!Number.isFinite(amount)||amount<=0"));
assert.ok(!handler.includes("Number(expenseForm.amount)||0"));
assert.ok(handler.indexOf("!Number.isFinite(amount)||amount<=0") < handler.indexOf('from("condominium_ledger_entries").insert'));
assert.ok(handler.indexOf('outcome.status==="unknown"') < handler.indexOf("setShowExpense(false)"));
assert.ok(handler.includes('setError(e?.message||"Impossibile registrare la spesa del lavoro.")'));
assert.equal((packageJson.scripts.test.match(/node scripts\/test-work-expense-save-idempotency\.mjs/g) || []).length, 1);

const id = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
const base = {
  workspace_id: "workspace-1", condominium_id: "condominium-1", fiscal_year_id: "fiscal-year-1",
  entry_date: "2026-12-01", direction: "Uscita", category: "Manutenzione",
  description: "Riparazione ascensore", amount: 125.5, payment_status: "Da pagare",
  due_date: "2026-12-15", supplier_id: null, notes: "Intervento urgente",
  data: { work_id: "work-1", source: "Manutenzioni e lavori" },
};
const key = "workspace-1:condominium-1:work-1";
function pendingRequest() {
  const pending = {};
  const request = getOrCreateWorkExpenseRequest({ pending, key, payload: base, createId: () => id });
  return { pending, request };
}
function rowFor(request, changes = {}) {
  return { ...base, id: request.id, data: { ...base.data, work_expense_request_id: request.id }, ...changes };
}
const clone = value => JSON.parse(JSON.stringify(value));

// Same request identity and original local date are retained; changed payload is rejected.
{
  const { pending, request } = pendingRequest();
  const again = getOrCreateWorkExpenseRequest({ pending, key, payload: { ...base }, createId: () => otherId });
  assert.equal(again.id, id);
  assert.equal(again.entryDate, "2026-12-01");
  assert.throws(() => getOrCreateWorkExpenseRequest({
    pending, key, payload: { ...base, amount: 126 }, createId: () => otherId,
  }), error => error.code === "WORK_EXPENSE_PENDING_DIFFERENT_PAYLOAD");
  assert.equal(clearWorkExpenseRequest({ pending, key, id: otherId }), false);
  assert.equal(clearWorkExpenseRequest({ pending, key, id }), true);
}

// A normal acknowledged insert needs no reconciliation read.
{
  const { request } = pendingRequest();
  const payload = rowFor(request);
  let reads = 0;
  const result = await insertWorkExpenseWithOutcome({
    requestId: request.id, payload,
    write: async () => ({ data: clone(payload), error: null }),
    read: async () => { reads++; return { data: null, error: null }; },
  });
  assert.equal(result.status, "persisted");
  assert.equal(result.reconciled, false);
  assert.equal(reads, 0);
}

// A committed insert with a lost response and stale first read is retried with the same PK.
{
  const { request } = pendingRequest();
  const payload = rowFor(request);
  const rows = new Map();
  const attemptedIds = [];
  let reads = 0;
  const write = async () => {
    attemptedIds.push(payload.id);
    if (!rows.has(payload.id)) rows.set(payload.id, clone(payload));
    if (attemptedIds.length === 1) throw new TypeError("fetch failed after database commit");
    return { data: null, error: { code: "23505", message: "duplicate key" } };
  };
  const read = async () => {
    reads++;
    return reads === 1 ? { data: null, error: null } : { data: rows.get(payload.id), error: null };
  };
  const first = await insertWorkExpenseWithOutcome({ requestId: request.id, payload, write, read });
  assert.equal(first.status, "unknown");
  const second = await insertWorkExpenseWithOutcome({ requestId: request.id, payload, write, read });
  assert.equal(second.status, "persisted");
  assert.equal(second.reconciled, true);
  assert.deepEqual(attemptedIds, [id, id]);
  assert.equal(rows.size, 1);
}

// Reconciliation read failure remains unknown.
{
  const { request } = pendingRequest();
  const result = await insertWorkExpenseWithOutcome({
    requestId: request.id, payload: rowFor(request),
    write: async () => { throw new TypeError("network disconnected"); },
    read: async () => ({ data: null, error: { code: "08006" } }),
  });
  assert.equal(result.status, "unknown");
}

// A definitive database rejection is safe to correct and retry with a new request.
{
  const { request } = pendingRequest();
  const result = await insertWorkExpenseWithOutcome({
    requestId: request.id, payload: rowFor(request),
    write: async () => ({ data: null, error: { code: "23514" } }),
    read: async () => ({ data: null, error: null }),
  });
  assert.equal(result.status, "rejected");
}

// A unique conflict without a readable row remains ambiguous.
{
  const { request } = pendingRequest();
  const result = await insertWorkExpenseWithOutcome({
    requestId: request.id, payload: rowFor(request),
    write: async () => ({ data: null, error: { code: "23505" } }),
    read: async () => ({ data: null, error: null }),
  });
  assert.equal(result.status, "unknown");
}

// HTTP timeout/early-data responses remain ambiguous because the server may have committed.
{
  const { request } = pendingRequest();
  const result = await insertWorkExpenseWithOutcome({
    requestId: request.id, payload: rowFor(request),
    write: async () => ({ data: null, error: { status: 408, message: "request timeout" } }),
    read: async () => ({ data: null, error: null }),
  });
  assert.equal(result.status, "unknown");
}

// A row with the same ID but different content is never treated as success.
{
  const { request } = pendingRequest();
  const result = await insertWorkExpenseWithOutcome({
    requestId: request.id, payload: rowFor(request),
    write: async () => ({ data: null, error: { code: "23505" } }),
    read: async () => ({ data: rowFor(request, { amount: 999 }), error: null }),
  });
  assert.equal(result.status, "conflict");
}

// The helper independently rejects zero amounts before invoking the writer.
{
  const { request } = pendingRequest();
  await assert.rejects(() => insertWorkExpenseWithOutcome({
    requestId: request.id, payload: rowFor(request, { amount: 0 }),
    write: async () => { throw new Error("must not run"); },
    read: async () => ({ data: null, error: null }),
  }), error => error.code === "WORK_EXPENSE_WRITE_ARGUMENTS_INVALID");
}

console.log("PASS work-expense idempotent retry regression: stable UUID, lost-response reconciliation, same-ID retry, no duplicate ledger row, strict amount validation and scoped UI wiring.");
