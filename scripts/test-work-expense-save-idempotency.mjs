import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  clearWorkExpenseRequest,
  getOrCreateWorkExpenseRequest,
  insertWorkExpenseWithOutcome,
  readPendingWorkExpenseRequest,
} from "../src/lib/workExpenseSave.mjs";

const source = await readFile(new URL("../src/RegisterPage.tsx", import.meta.url), "utf8");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const start = source.indexOf("async function saveWorkExpense");
const end = source.indexOf("async function openWorkHistory", start);
assert.notEqual(start, -1);
assert.ok(end > start);
const handler = source.slice(start, end);

assert.ok(source.includes('import { readPendingWorkExpenseRequest, getOrCreateWorkExpenseRequest, clearWorkExpenseRequest, insertWorkExpenseWithOutcome } from "./lib/workExpenseSave.mjs";'));
assert.ok(source.includes("pendingWorkExpenseRequests=useRef"));
assert.ok(handler.includes("supabase.auth.getSession()") && handler.includes("sessionData.session?.user?.id"), "the pending key must be scoped to the authenticated user");
assert.ok(handler.includes('workspaceId+":"+userId+":"+dbId+":"+expenseWork.id'), "the pending key must include user, workspace, condominium and work");
assert.ok(handler.includes("readPendingWorkExpenseRequest"));
assert.ok(handler.includes("expenseForm.entry_date||pendingRequest?.entryDate||localISODate()"), "reload retry must preserve the first local date");
assert.ok(handler.includes("await getOrCreateWorkExpenseRequest"));
assert.ok(handler.includes("insertWorkExpenseWithOutcome"));
assert.ok(handler.includes('.eq("id",request.id)'));
assert.ok(handler.includes('.eq("workspace_id",workspaceId)'));
assert.ok(handler.includes('.eq("condominium_id",dbId)'));
assert.ok(handler.includes("work_expense_request_id:request.id"));
assert.ok(handler.includes("!Number.isFinite(amount)||amount<=0"));
assert.ok(!handler.includes("Number(expenseForm.amount)||0"));
assert.ok(handler.indexOf("!Number.isFinite(amount)||amount<=0") < handler.indexOf('from("condominium_ledger_entries").insert'));
assert.ok(handler.indexOf('outcome.status==="unknown"') < handler.indexOf("setShowExpense(false)"));
assert.ok(handler.includes("token di sessione non è stato rimosso"));
assert.equal((packageJson.scripts.test.match(/node scripts\/test-work-expense-save-idempotency\.mjs/g) || []).length, 1);

class MemoryStorage {
  #values = new Map();
  getItem(key) { return this.#values.has(key) ? this.#values.get(key) : null; }
  setItem(key, value) { this.#values.set(key, String(value)); }
  removeItem(key) { this.#values.delete(key); }
}
const id = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
const thirdId = "33333333-3333-4333-8333-333333333333";
const base = {
  workspace_id: "workspace-1", condominium_id: "condominium-1", fiscal_year_id: "fiscal-year-1",
  entry_date: "2026-12-01", direction: "Uscita", category: "Manutenzione",
  description: "Riparazione ascensore", amount: 125.5, payment_status: "Da pagare",
  due_date: "2026-12-15", supplier_id: null, notes: "Intervento urgente",
  data: { work_id: "work-1", source: "Manutenzioni e lavori" },
};
const key = "workspace-1:user-1:condominium-1:work-1";
const storageKey = "bethag:work-expense-pending:v1:" + encodeURIComponent(key);
function rowFor(request, changes = {}) {
  return { ...base, id: request.id, data: { ...base.data, work_expense_request_id: request.id }, ...changes };
}
const clone = value => JSON.parse(JSON.stringify(value));
async function makeRequest({ pending = {}, storage = new MemoryStorage(), requestKey = key, payload = base, createId = () => id } = {}) {
  const request = await getOrCreateWorkExpenseRequest({ pending, key: requestKey, payload, createId, storage });
  return { pending, storage, request, requestKey };
}

// Same request identity and original local date are retained; changed payload is rejected.
{
  const { pending, storage, request } = await makeRequest();
  const again = await getOrCreateWorkExpenseRequest({ pending, key, payload: { ...base }, storage, createId: () => otherId });
  assert.equal(again.id, id);
  assert.equal(again.entryDate, "2026-12-01");
  assert.match(again.fingerprint, /^[0-9a-f]{64}$/i, "only a SHA-256 digest, not the accounting payload, is persisted");
  await assert.rejects(() => getOrCreateWorkExpenseRequest({
    pending, key, payload: { ...base, amount: 126 }, storage, createId: () => otherId,
  }), error => error.code === "WORK_EXPENSE_PENDING_DIFFERENT_PAYLOAD");
  assert.equal(clearWorkExpenseRequest({ pending, key, id: otherId, storage }), false);
  assert.equal(clearWorkExpenseRequest({ pending, key, id, storage }), true);
  assert.equal(storage.getItem(storageKey), null);
  const next = await getOrCreateWorkExpenseRequest({ pending, key, payload: base, storage, createId: () => otherId });
  assert.equal(next.id, otherId, "a confirmed/cleared expense permits a new expense for the same work");
}

// A committed insert with a lost response remains idempotent after a full Register reload.
{
  const storage = new MemoryStorage();
  const firstPending = {};
  const request = await getOrCreateWorkExpenseRequest({ pending: firstPending, key, payload: base, storage, createId: () => id });
  const payload = rowFor(request);
  const rows = new Map();
  let firstReads = 0;
  const first = await insertWorkExpenseWithOutcome({
    requestId: request.id, payload,
    write: async () => {
      rows.set(payload.id, clone(payload));
      throw new TypeError("fetch failed after database commit");
    },
    read: async () => {
      firstReads++;
      return { data: null, error: null };
    },
  });
  assert.equal(first.status, "unknown");
  assert.equal(firstReads, 1);

  // Simulate reload: the React ref is lost, but sessionStorage survives in the same tab.
  const afterReloadPending = {};
  const restored = readPendingWorkExpenseRequest({ pending: afterReloadPending, key, storage });
  assert.equal(restored.id, id);
  assert.equal(restored.entryDate, "2026-12-01");
  const retryRequest = await getOrCreateWorkExpenseRequest({
    pending: afterReloadPending, key, payload: base, storage, createId: () => otherId,
  });
  assert.equal(retryRequest.id, id, "reload must reuse the persisted request UUID");

  const retry = await insertWorkExpenseWithOutcome({
    requestId: retryRequest.id,
    payload: rowFor(retryRequest),
    write: async () => ({ data: null, error: { code: "23505", message: "duplicate key" } }),
    read: async () => ({ data: rows.get(id), error: null }),
  });
  assert.equal(retry.status, "persisted");
  assert.equal(retry.reconciled, true);
  assert.equal(rows.size, 1, "a reload retry must not create a second ledger row");
}

// A changed payload after reload is rejected against the stored SHA-256 fingerprint.
{
  const storage = new MemoryStorage();
  await getOrCreateWorkExpenseRequest({ pending: {}, key, payload: base, storage, createId: () => id });
  await assert.rejects(() => getOrCreateWorkExpenseRequest({
    pending: {}, key, payload: { ...base, amount: 126 }, storage, createId: () => otherId,
  }), error => error.code === "WORK_EXPENSE_PENDING_DIFFERENT_PAYLOAD");
}

// A different authenticated user receives a different session key.
{
  const storage = new MemoryStorage();
  const first = await getOrCreateWorkExpenseRequest({ pending: {}, key, payload: base, storage, createId: () => id });
  const second = await getOrCreateWorkExpenseRequest({
    pending: {}, key: "workspace-1:user-2:condominium-1:work-1", payload: base, storage, createId: () => otherId,
  });
  assert.equal(first.id, id);
  assert.equal(second.id, otherId);
}

// A normal acknowledged insert needs no reconciliation read.
{
  const { request } = await makeRequest();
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
  const { request } = await makeRequest();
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
  const { request } = await makeRequest();
  const result = await insertWorkExpenseWithOutcome({
    requestId: request.id, payload: rowFor(request),
    write: async () => { throw new TypeError("network disconnected"); },
    read: async () => ({ data: null, error: { code: "08006" } }),
  });
  assert.equal(result.status, "unknown");
}

// A definitive database rejection is safe to correct and retry with a new request.
{
  const { request, pending, storage, requestKey } = await makeRequest();
  const result = await insertWorkExpenseWithOutcome({
    requestId: request.id, payload: rowFor(request),
    write: async () => ({ data: null, error: { code: "23514" } }),
    read: async () => ({ data: null, error: null }),
  });
  assert.equal(result.status, "rejected");
  assert.equal(clearWorkExpenseRequest({ pending, key: requestKey, id: request.id, storage }), true);
}

// A unique conflict without a readable row remains ambiguous.
{
  const { request } = await makeRequest();
  const result = await insertWorkExpenseWithOutcome({
    requestId: request.id, payload: rowFor(request),
    write: async () => ({ data: null, error: { code: "23505" } }),
    read: async () => ({ data: null, error: null }),
  });
  assert.equal(result.status, "unknown");
}

// HTTP timeout/early-data responses remain ambiguous because the server may have committed.
{
  const { request } = await makeRequest();
  const result = await insertWorkExpenseWithOutcome({
    requestId: request.id, payload: rowFor(request),
    write: async () => ({ data: null, error: { status: 408, message: "request timeout" } }),
    read: async () => ({ data: null, error: null }),
  });
  assert.equal(result.status, "unknown");
}

// A row with the same ID but different content is never treated as success.
{
  const { request } = await makeRequest();
  const result = await insertWorkExpenseWithOutcome({
    requestId: request.id, payload: rowFor(request),
    write: async () => ({ data: null, error: { code: "23505" } }),
    read: async () => ({ data: rowFor(request, { amount: 999 }), error: null }),
  });
  assert.equal(result.status, "conflict");
}

// The helper independently rejects zero amounts before invoking the writer.
{
  const { request } = await makeRequest();
  await assert.rejects(() => insertWorkExpenseWithOutcome({
    requestId: request.id, payload: rowFor(request, { amount: 0 }),
    write: async () => { throw new Error("must not run"); },
    read: async () => ({ data: null, error: null }),
  }), error => error.code === "WORK_EXPENSE_WRITE_ARGUMENTS_INVALID");
}

// Storage unavailable or corrupted must fail closed before any ledger write.
{
  await assert.rejects(() => getOrCreateWorkExpenseRequest({
    pending: {}, key, payload: base, storage: null, createId: () => thirdId,
  }), error => error.code === "WORK_EXPENSE_SESSION_STORAGE_UNAVAILABLE");
  const storage = new MemoryStorage();
  storage.setItem(storageKey, "{");
  assert.throws(() => readPendingWorkExpenseRequest({ pending: {}, key, storage }),
    error => error.code === "WORK_EXPENSE_PENDING_UNREADABLE");
}

console.log("PASS work-expense session idempotency regression: SHA-256 fingerprint, user-scoped session token, reload recovery, same-ID retry, no duplicate ledger row, strict amount validation and fail-closed storage handling.");
