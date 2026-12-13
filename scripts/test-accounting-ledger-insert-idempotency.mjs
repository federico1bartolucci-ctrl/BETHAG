import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  clearAccountingLedgerRequest,
  getOrCreateAccountingLedgerRequest,
  insertAccountingLedgerEntryWithOutcome,
  readPendingAccountingLedgerRequest,
} from "../src/lib/accountingLedgerEntrySave.mjs";
import { insertWorkExpenseWithOutcome } from "../src/lib/workExpenseSave.mjs";

function createStorage({ failGet = false, failSet = false, failRemove = false } = {}) {
  const values = new Map();
  return {
    values,
    getItem(key) {
      if (failGet) throw new Error("sessionStorage read denied");
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      if (failSet) throw new Error("sessionStorage quota exceeded");
      values.set(key, String(value));
    },
    removeItem(key) {
      if (failRemove) throw new Error("sessionStorage remove denied");
      values.delete(key);
    },
  };
}

const key = "workspace-1:user-1:condominium-1:accounting-ledger-create";
const payload = {
  workspace_id: "workspace-1",
  condominium_id: "condominium-1",
  fiscal_year_id: "fiscal-year-1",
  entry_date: "2026-12-02",
  direction: "Uscita",
  category: "Manutenzione",
  description: "Riparazione cancello",
  amount: 240,
  payment_status: "Da pagare",
  due_date: "2026-12-20",
  supplier_id: "supplier-1",
  unit_id: "unit-1",
  member_id: "member-1",
  document_id: "document-1",
  fund_id: "fund-1",
  expense_type: "Straordinaria",
  notes: "Preventivo approvato",
};
const requestId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const storage = createStorage();
const firstPending = {};

const firstRequest = await getOrCreateAccountingLedgerRequest({
  pending: firstPending,
  key,
  payload,
  storage,
  createId: () => requestId,
});
assert.equal(firstRequest.id, requestId);
assert.equal(storage.values.size, 1, "the stable ID and hash must be stored before the ledger INSERT");
const storedKey = [...storage.values.keys()][0];

const ledgerPayload = {
  ...payload,
  id: requestId,
  data: { accounting_ledger_request_id: requestId },
};
const rows = new Map();
const firstOutcome = await insertAccountingLedgerEntryWithOutcome({
  requestId,
  payload: ledgerPayload,
  write: async () => {
    rows.set(requestId, { ...ledgerPayload });
    return { data: null, error: Object.assign(new Error("response lost after commit"), { status: 408 }) };
  },
  read: async () => ({ data: null, error: null }),
});
assert.equal(firstOutcome.status, "unknown", "a lost response and stale reconciliation read must remain ambiguous");
assert.equal(rows.size, 1, "the simulated first INSERT committed exactly one row");

assert.throws(
  () => readPendingAccountingLedgerRequest({
    pending: {},
    key,
    storage: createStorage({ failGet: true }),
  }),
  error => error.code === "WORK_EXPENSE_SESSION_STORAGE_UNAVAILABLE",
  "unavailable storage must not silently generate a new request ID",
);

await assert.rejects(
  () => getOrCreateAccountingLedgerRequest({
    pending: {},
    key,
    payload: { ...payload, amount: 241 },
    storage,
    createId: () => "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  }),
  error => error.code === "WORK_EXPENSE_PENDING_DIFFERENT_PAYLOAD",
  "a changed accounting payload must not replace an unresolved ledger request",
);

const reloadedPending = {};
const recovered = readPendingAccountingLedgerRequest({ pending: reloadedPending, key, storage });
assert.equal(recovered.id, requestId, "a reload in the same tab must recover the original ID");
const retryRequest = await getOrCreateAccountingLedgerRequest({
  pending: reloadedPending,
  key,
  payload,
  storage,
  createId: () => {
    throw new Error("a recovered token must not generate a new UUID");
  },
});
assert.equal(retryRequest.id, requestId);

const retryOutcome = await insertAccountingLedgerEntryWithOutcome({
  requestId,
  payload: ledgerPayload,
  write: async () => ({ data: null, error: { code: "23505" } }),
  read: async () => ({ data: rows.get(requestId), error: null }),
});
assert.deepEqual(retryOutcome, { status: "persisted", reconciled: true });
assert.equal(rows.size, 1, "retry must reconcile the original row rather than create a duplicate");

const changedOptionalFieldOutcome = await insertAccountingLedgerEntryWithOutcome({
  requestId,
  payload: ledgerPayload,
  write: async () => ({ data: null, error: { code: "23505" } }),
  read: async () => ({
    data: { ...rows.get(requestId), unit_id: "unit-other" },
    error: null,
  }),
});
assert.equal(changedOptionalFieldOutcome.status, "conflict", "unit/member/document/fund/expense type differences must not be accepted as the same row");

assert.equal(clearAccountingLedgerRequest({
  pending: reloadedPending,
  key,
  id: requestId,
  storage,
}), true);
assert.equal(storage.getItem(storedKey), null, "confirmed reconciliation must clear the session token");

const otherUserRequest = await getOrCreateAccountingLedgerRequest({
  pending: {},
  key: "workspace-1:user-2:condominium-1:accounting-ledger-create",
  payload,
  storage,
  createId: () => "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
});
assert.notEqual(otherUserRequest.id, requestId, "the authenticated user is part of the idempotency scope");

const failedWriteStorage = createStorage({ failSet: true });
await assert.rejects(
  () => getOrCreateAccountingLedgerRequest({
    pending: {},
    key,
    payload,
    storage: failedWriteStorage,
    createId: () => "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  }),
  error => error.code === "WORK_EXPENSE_SESSION_STORAGE_UNAVAILABLE",
  "session persistence failure must stop before any ledger writer runs",
);

const failedRemoveStorage = createStorage({ failRemove: true });
const failedRemovePending = {};
const pendingForCleanup = await getOrCreateAccountingLedgerRequest({
  pending: failedRemovePending,
  key,
  payload,
  storage: failedRemoveStorage,
  createId: () => "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
});
assert.equal(clearAccountingLedgerRequest({
  pending: failedRemovePending,
  key,
  id: pendingForCleanup.id,
  storage: failedRemoveStorage,
}), false);
assert.equal(failedRemovePending[key].id, pendingForCleanup.id, "failed cleanup must preserve the unresolved token");

// The shared matcher must not compare optional database-default columns omitted by work-expense payloads.
{
  const workExpenseId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  const workExpensePayload = {
    id: workExpenseId,
    workspace_id: "workspace-1",
    condominium_id: "condominium-1",
    fiscal_year_id: "fiscal-year-1",
    entry_date: "2026-12-02",
    direction: "Uscita",
    category: "Manutenzione",
    description: "Spesa intervento",
    amount: 80,
    payment_status: "Da pagare",
    due_date: "2026-12-15",
    supplier_id: null,
    notes: "",
    data: { work_expense_request_id: workExpenseId, work_id: "work-1" },
  };
  const dbRow = {
    ...workExpensePayload,
    unit_id: null,
    member_id: null,
    document_id: null,
    fund_id: null,
    expense_type: "Ordinaria",
  };
  const outcome = await insertWorkExpenseWithOutcome({
    requestId: workExpenseId,
    payload: workExpensePayload,
    write: async () => ({ data: null, error: { code: "23505" } }),
    read: async () => ({ data: dbRow, error: null }),
  });
  assert.equal(outcome.status, "persisted", "database-default optional columns absent from the request must not break work-expense reconciliation");
}

const accountingSource = await readFile(new URL("../src/AccountingPage.tsx", import.meta.url), "utf8");
const saveStart = accountingSource.indexOf("async function saveLedger");
const saveEnd = accountingSource.indexOf("async function saveFund", saveStart);
assert.ok(saveStart >= 0 && saveEnd > saveStart, "saveLedger handler must be present");
const saveLedger = accountingSource.slice(saveStart, saveEnd);
assert.ok(accountingSource.includes("useRef"), "pending ledger identity must survive component rerenders");
assert.ok(accountingSource.includes("pendingLedgerRequests = useRef"), "the component must retain the pending request map");
assert.ok(accountingSource.includes("accountingLedgerEntrySave.mjs"), "the Accounting page must use the idempotent ledger adapter");
assert.ok(saveLedger.includes("supabase.auth.getSession()"), "the idempotency scope must be bound to the authenticated user");
assert.ok(saveLedger.includes("userId + \":\" + dbCondominiumId + \":accounting-ledger-create"), "the request key must include user, workspace and condominium");
assert.ok(saveLedger.includes("readPendingAccountingLedgerRequest"), "pending state must be recovered before building the retry payload");
assert.ok(saveLedger.includes("entry_date: pendingRequest?.entryDate || payload.entry_date"), "the original local entry date must survive a reload");
assert.ok(saveLedger.includes("insertAccountingLedgerEntryWithOutcome"), "new ledger inserts must reconcile ambiguous outcomes");
assert.ok(saveLedger.includes(".eq(\"id\", request.id)") && saveLedger.includes(".eq(\"workspace_id\", workspaceId)") && saveLedger.includes(".eq(\"condominium_id\", dbCondominiumId)"), "reconciliation must use exact ID, workspace and condominium");
assert.ok(!saveLedger.includes(".insert(payload)"), "the create path must not retain an unguarded ledger INSERT");
assert.ok(saveLedger.includes("requireUpdatedLedgerEntry(result)"), "the existing guarded edit path must remain intact");

console.log("PASS accounting ledger insert idempotency regression: commit/lost-response/stale-read retry, same-ID reconciliation, no duplicate row, full accounting-field comparison, user scope and fail-closed session storage.");
