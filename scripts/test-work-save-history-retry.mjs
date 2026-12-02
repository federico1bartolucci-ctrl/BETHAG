import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  clearWorkSaveRequest,
  getOrCreateWorkSaveRequest,
  saveWorkWithHistory,
} from "../src/lib/workSaveWithHistory.mjs";

const pending = Object.create(null);
const key = "workspace:actor:condominium:new";
const payload = {
  workspace_id: "11111111-1111-4111-8111-111111111111",
  condominium_id: "22222222-2222-4222-8222-222222222222",
  title: "Rifacimento facciata",
  category: "Manutenzione",
  estimated_amount: 1200,
  approved_amount: 1000,
  actual_amount: 0,
  progress_percent: 0,
  supplier_id: null,
  register_item_id: null,
  fund_id: null,
  start_date: null,
  expected_end_date: null,
  actual_end_date: null,
  description: "",
  status: "Da programmare",
  priority: "Media",
  notes: "",
};
const eventPayload = {
  workspace_id: payload.workspace_id,
  condominium_id: payload.condominium_id,
  event_type: "Creazione",
  event_date: "2026-12-02",
  title: "Intervento creato",
  description: payload.title,
  amount: payload.estimated_amount,
  data: { source: "BETHAG" },
};
let idCounter = 0;
const createId = () => {
  idCounter += 1;
  return `aaaaaaaa-aaaa-4aaa-8aaa-${String(idCounter).padStart(12, "0")}`;
};
const legacyWorkRows = [];
let legacyId = 0;
let failLegacyHistoryOnce = true;
async function legacySaveWorkAttempt() {
  legacyId += 1;
  const workId = `bbbbbbbb-bbbb-4bbb-8bbb-${String(legacyId).padStart(12, "0")}`;
  legacyWorkRows.push({ id: workId, ...payload });
  if (failLegacyHistoryOnce) {
    failLegacyHistoryOnce = false;
    throw new Error("history insert failed after work insert");
  }
  return workId;
}
await assert.rejects(legacySaveWorkAttempt, /history insert failed/);
await legacySaveWorkAttempt();
assert.equal(legacyWorkRows.length, 2, "the previous create-then-history flow reproduces a duplicate work row on blind retry");
assert.notEqual(legacyWorkRows[0].id, legacyWorkRows[1].id);

const request = getOrCreateWorkSaveRequest({ pending, key, payload, eventDate: "2026-12-02", createId });
const afterMidnightRetry = getOrCreateWorkSaveRequest({ pending, key, payload, eventDate: "2026-12-03", createId });
assert.equal(afterMidnightRetry.eventDate, request.eventDate, "a retry must preserve the original event date across midnight");
assert.equal(request.workId, "aaaaaaaa-aaaa-4aaa-8aaa-000000000001");
assert.equal(request.eventId, "aaaaaaaa-aaaa-4aaa-8aaa-000000000002");

const workRows = new Map();
const eventRows = new Map();
const sameFields = (row, expected) => Object.entries(expected).every(([field, value]) => {
  const actual = row[field];
  if (typeof value === "number") return Number(actual) === value;
  return (actual ?? null) === (value ?? null);
});

let workWrites = 0;
let eventWrites = 0;
const reconciled = await saveWorkWithHistory({
  workId: request.workId,
  eventId: request.eventId,
  writeWork: async () => {
    workWrites += 1;
    workRows.set(request.workId, { id: request.workId, ...payload });
    return { data: null, error: new TypeError("response lost after work commit") };
  },
  readWork: async () => ({ data: workRows.get(request.workId) || null, error: null }),
  matchesWork: row => sameFields(row, payload),
  writeEvent: async () => {
    eventWrites += 1;
    eventRows.set(request.eventId, { id: request.eventId, work_id: request.workId, ...eventPayload });
    return { data: null, error: new TypeError("response lost after event commit") };
  },
  readEvent: async () => ({ data: eventRows.get(request.eventId) || null, error: null }),
  matchesEvent: row => row.id === request.eventId &&
    row.work_id === request.workId && sameFields(row, eventPayload),
});
assert.deepEqual(reconciled, { workId: request.workId, eventId: request.eventId });
assert.equal(workRows.size, 1, "a lost work-insert response must not create a second work");
assert.equal(eventRows.size, 1, "a lost event-insert response must not create a second history event");
assert.equal(workWrites, 1);
assert.equal(eventWrites, 1);
assert.equal(clearWorkSaveRequest({ pending, key, workId: request.workId, eventId: request.eventId }), true);
assert.equal(Object.keys(pending).length, 0);

// If the work is saved but the history insert is not confirmed, keep the same
// IDs. A retry reconciles the existing work and inserts only the missing event.
const pendingRetry = Object.create(null);
const retryKey = "workspace:actor:condominium:new";
const retryRequest = getOrCreateWorkSaveRequest({
  pending: pendingRetry, key: retryKey, payload, eventDate: "2026-12-02", createId,
});
const retryWorkRows = new Map();
const retryEventRows = new Map();
let firstEventAttempt = true;
await assert.rejects(() => saveWorkWithHistory({
  workId: retryRequest.workId,
  eventId: retryRequest.eventId,
  writeWork: async () => {
    retryWorkRows.set(retryRequest.workId, { id: retryRequest.workId, ...payload });
    return { data: { id: retryRequest.workId }, error: null };
  },
  readWork: async () => ({ data: retryWorkRows.get(retryRequest.workId) || null, error: null }),
  matchesWork: row => sameFields(row, payload),
  writeEvent: async () => {
    if (firstEventAttempt) {
      firstEventAttempt = false;
      return { data: null, error: new TypeError("event transport failed before commit") };
    }
    retryEventRows.set(retryRequest.eventId, { id: retryRequest.eventId, work_id: retryRequest.workId, ...eventPayload });
    return { data: { id: retryRequest.eventId }, error: null };
  },
  readEvent: async () => ({ data: retryEventRows.get(retryRequest.eventId) || null, error: null }),
  matchesEvent: row => row.id === retryRequest.eventId &&
    row.work_id === retryRequest.workId && sameFields(row, eventPayload),
}), error => error?.code === "WORK_SAVE_HISTORY_UNCONFIRMED" && error.workSaved === true);
assert.equal(retryWorkRows.size, 1);
assert.equal(retryEventRows.size, 0);
const retryAgain = getOrCreateWorkSaveRequest({
  pending: pendingRetry, key: retryKey, payload, eventDate: "2026-12-03", createId,
});
assert.equal(retryAgain.workId, retryRequest.workId);
assert.equal(retryAgain.eventId, retryRequest.eventId);
await saveWorkWithHistory({
  workId: retryAgain.workId,
  eventId: retryAgain.eventId,
  writeWork: async () => ({
    data: null,
    error: Object.assign(new Error("duplicate work ID"), { code: "23505" }),
  }),
  readWork: async () => ({ data: retryWorkRows.get(retryAgain.workId) || null, error: null }),
  matchesWork: row => sameFields(row, payload),
  writeEvent: async () => {
    retryEventRows.set(retryAgain.eventId, { id: retryAgain.eventId, work_id: retryAgain.workId, ...eventPayload });
    return { data: { id: retryAgain.eventId }, error: null };
  },
  readEvent: async () => ({ data: retryEventRows.get(retryAgain.eventId) || null, error: null }),
  matchesEvent: row => row.id === retryAgain.eventId &&
    row.work_id === retryAgain.workId && sameFields(row, eventPayload),
});
assert.equal(retryWorkRows.size, 1, "retry must reuse the original work primary key");
assert.equal(retryEventRows.size, 1, "retry must create exactly one missing history event");
assert.equal(clearWorkSaveRequest({
  pending: pendingRetry, key: retryKey, workId: retryAgain.workId, eventId: retryAgain.eventId,
}), true);

assert.throws(() => getOrCreateWorkSaveRequest({
  pending: Object.assign(Object.create(null), {
    [key]: { ...request, fingerprint: "different-payload" },
  }),
  key,
  payload,
  eventDate: "2026-12-02",
  createId,
}), error => error?.code === "WORK_SAVE_PENDING_DIFFERENT_PAYLOAD");

const registerSource = await readFile(new URL("../src/RegisterPage.tsx", import.meta.url), "utf8");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.match(registerSource, /getOrCreateWorkSaveRequest\([\s\S]*?eventDate:localISODate\(\)/);
assert.match(registerSource, /event_date:request\.eventDate/);
assert.match(registerSource, /saveWorkWithHistory\(\{/);
assert.match(registerSource, /async function auditWork[\\s\\S]*?return error\\|\\|null/);
assert.match(registerSource, /if\\(auditError\\)setError\\(/);
assert.equal((packageJson.scripts.test.match(/test-work-save-history-retry/g) || []).length, 1);

console.log("PASS runtime: Register work saves reconcile lost work/event responses by stable IDs and retry without duplicate work rows or history events.");
