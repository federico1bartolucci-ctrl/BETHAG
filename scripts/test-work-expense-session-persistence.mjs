import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  clearWorkExpenseRequest,
  getOrCreateWorkExpenseRequest,
} from "../src/lib/workExpenseSave.mjs";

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

const key = "workspace-1:condominium-1:work-1";
const payload = {
  workspace_id: "workspace-1",
  condominium_id: "condominium-1",
  fiscal_year_id: "fiscal-year-1",
  entry_date: "2026-12-02",
  direction: "Uscita",
  category: "Manutenzione",
  description: "Riparazione ascensore",
  amount: 125,
  payment_status: "Da pagare",
  due_date: "2026-12-15",
  supplier_id: null,
  notes: "Verifica impianto",
  data: { work_id: "work-1", source: "Manutenzioni e lavori" },
};
const firstId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const secondId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const storage = createStorage();
const mountedPending = {};

const first = getOrCreateWorkExpenseRequest({
  pending: mountedPending,
  key,
  payload,
  storage,
  createId: () => firstId,
});
assert.equal(first.id, firstId);
assert.equal(storage.values.size, 1, "the request identity must be persisted before the database writer runs");
const storedKey = [...storage.values.keys()][0];
assert.ok(storedKey.startsWith("bethag:work-expense-pending:v1:"));

let unexpectedIdGeneration = 0;
const remountedPending = {};
const afterReload = getOrCreateWorkExpenseRequest({
  pending: remountedPending,
  key,
  payload,
  storage,
  createId: () => {
    unexpectedIdGeneration += 1;
    return secondId;
  },
});
assert.equal(afterReload.id, firstId, "a reload in the same tab must recover the original request UUID");
assert.equal(afterReload.fingerprint, first.fingerprint);
assert.equal(afterReload.entryDate, first.entryDate);
assert.equal(unexpectedIdGeneration, 0, "a persisted request must be reused, not replaced with a new UUID");

assert.throws(
  () => getOrCreateWorkExpenseRequest({
    pending: {},
    key,
    payload: { ...payload, amount: 130 },
    storage,
    createId: () => secondId,
  }),
  error => error.code === "WORK_EXPENSE_PENDING_DIFFERENT_PAYLOAD",
  "changed data must not replace an unresolved request after reload",
);

assert.equal(clearWorkExpenseRequest({
  pending: remountedPending,
  key,
  id: secondId,
  storage,
}), false, "a different request ID must not clear the pending token");
assert.notEqual(storage.getItem(storedKey), null);

assert.equal(clearWorkExpenseRequest({
  pending: remountedPending,
  key,
  id: firstId,
  storage,
}), true);
assert.equal(storage.getItem(storedKey), null, "confirmed completion must remove the session token");
assert.equal(Object.hasOwn(remountedPending, key), false);

const nextRequest = getOrCreateWorkExpenseRequest({
  pending: {},
  key,
  payload,
  storage,
  createId: () => secondId,
});
assert.equal(nextRequest.id, secondId, "a new expense may receive a new ID only after the prior token is cleared");

const isolatedRequest = getOrCreateWorkExpenseRequest({
  pending: {},
  key: "workspace-1:condominium-1:work-2",
  payload: { ...payload, data: { ...payload.data, work_id: "work-2" } },
  storage,
  createId: () => "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
});
assert.notEqual(isolatedRequest.id, nextRequest.id, "pending tokens must be isolated by work context");

const failedWriteStorage = createStorage({ failSet: true });
const failedWritePending = {};
assert.throws(
  () => getOrCreateWorkExpenseRequest({
    pending: failedWritePending,
    key,
    payload,
    storage: failedWriteStorage,
    createId: () => firstId,
  }),
  error => error.code === "WORK_EXPENSE_PENDING_STORAGE_FAILED",
  "storage failure must stop before any ledger insert can be attempted",
);
assert.deepEqual(failedWritePending, {}, "a token that was not durably stored must not enter the in-memory pending map");

const failedReadStorage = createStorage({ failGet: true });
assert.throws(
  () => getOrCreateWorkExpenseRequest({
    pending: {},
    key,
    payload,
    storage: failedReadStorage,
    createId: () => firstId,
  }),
  error => error.code === "WORK_EXPENSE_PENDING_STORAGE_UNAVAILABLE",
);

const corruptedStorage = createStorage();
corruptedStorage.values.set(storedKey, "{");
assert.throws(
  () => getOrCreateWorkExpenseRequest({
    pending: {},
    key,
    payload,
    storage: corruptedStorage,
    createId: () => secondId,
  }),
  error => error.code === "WORK_EXPENSE_PENDING_UNREADABLE",
  "corrupt session state must fail closed instead of generating a new ID",
);

const failedRemoveStorage = createStorage({ failRemove: true });
const failedRemovePending = {};
getOrCreateWorkExpenseRequest({
  pending: failedRemovePending,
  key,
  payload,
  storage: failedRemoveStorage,
  createId: () => firstId,
});
assert.equal(clearWorkExpenseRequest({
  pending: failedRemovePending,
  key,
  id: firstId,
  storage: failedRemoveStorage,
}), false, "failed token cleanup must preserve the pending identity");
assert.equal(failedRemovePending[key].id, firstId);

const registerSource = await readFile(new URL("../src/RegisterPage.tsx", import.meta.url), "utf8");
const handlerStart = registerSource.indexOf("async function saveWorkExpense");
const handlerEnd = registerSource.indexOf("async function openWorkHistory", handlerStart);
assert.ok(handlerStart >= 0 && handlerEnd > handlerStart, "saveWorkExpense handler must be present");
const handler = registerSource.slice(handlerStart, handlerEnd);
assert.ok(handler.includes("const pendingStorage=window.sessionStorage;"), "the browser session store must be acquired before the write");
assert.ok(handler.includes("getOrCreateWorkExpenseRequest({pending:pendingWorkExpenseRequests.current,key:requestKey,payload,storage:pendingStorage})"));
assert.equal(
  (handler.match(/clearWorkExpenseRequest\(\{pending:pendingWorkExpenseRequests\.current,key:requestKey,id:request\.id,storage:pendingStorage\}\)/g) || []).length,
  2,
  "both definitive rejection and confirmed success must clear the persisted token",
);
assert.ok(
  handler.indexOf("const pendingStorage=window.sessionStorage;") < handler.indexOf("insertWorkExpenseWithOutcome"),
  "session persistence must be established before the ledger insert",
);

console.log("PASS work-expense session persistence regression: same-tab reload recovery, stable UUID/fingerprint/date, changed-payload rejection, fail-closed storage errors, scoped tokens and safe cleanup.");
