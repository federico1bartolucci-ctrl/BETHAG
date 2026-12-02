import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadExistingWorkProgress } from "../src/lib/workProgressExistingLookup.mjs";

function mockClient({ data = null, error = null } = {}) {
  const calls = [];
  const query = {
    select(columns) { calls.push(["select", columns]); return query; },
    eq(column, value) { calls.push(["eq", column, value]); return query; },
    maybeSingle() { calls.push(["maybeSingle"]); return Promise.resolve({ data, error }); },
  };
  return {
    calls,
    client: {
      from(table) { calls.push(["from", table]); return query; },
    },
  };
}

const input = {
  workspaceId: "workspace-a",
  workId: "work-a",
  progressNo: 2,
};

// Reproduce the old implementation: it destructured only data and treated a
// failed maybeSingle() read as proof that no existing SAL row was present.
const readFailure = new Error("simulated existing SAL lookup transport failure");
const baseline = mockClient({ data: null, error: readFailure });
const { data: oldExistingProgress } = await baseline.client
  .from("condominium_work_progress")
  .select("id,ledger_entry_id,amount,paid_amount,progress_date,title,notes")
  .eq("workspace_id", input.workspaceId)
  .eq("work_id", input.workId)
  .eq("progress_no", input.progressNo)
  .maybeSingle();
assert.equal(oldExistingProgress, null);
assert.ok(readFailure);
let oldFlowDownstreamWrites = 0;
if (!oldExistingProgress) oldFlowDownstreamWrites += 1;
assert.equal(oldFlowDownstreamWrites, 1,
  "the old data-only destructuring treated a failed lookup as an absent SAL and proceeded toward writes");
console.log("PASS baseline defect reproduced: existing SAL read error was ignored and the save path treated the row as new.");

const failed = mockClient({ data: null, error: readFailure });
let correctedFlowDownstreamWrites = 0;
await assert.rejects(
  async () => {
    const existing = await loadExistingWorkProgress({ client: failed.client, ...input });
    if (!existing) correctedFlowDownstreamWrites += 1;
  },
  error => error === readFailure,
);
assert.equal(correctedFlowDownstreamWrites, 0,
  "a failed existing-row lookup must stop before ledger insert or SAL upsert");
assert.deepEqual(failed.calls, [
  ["from", "condominium_work_progress"],
  ["select", "id,ledger_entry_id,amount,paid_amount,progress_date,title,notes"],
  ["eq", "workspace_id", "workspace-a"],
  ["eq", "work_id", "work-a"],
  ["eq", "progress_no", 2],
  ["maybeSingle"],
]);

const existingRow = { id: "progress-2", ledger_entry_id: "ledger-2" };
const existing = mockClient({ data: existingRow });
assert.deepEqual(
  await loadExistingWorkProgress({ client: existing.client, ...input }),
  existingRow,
  "a successful lookup must preserve the existing accounting link",
);

const absent = mockClient({ data: null });
assert.equal(
  await loadExistingWorkProgress({ client: absent.client, ...input }),
  null,
  "a successful empty lookup may be treated as a genuinely new SAL",
);

const backend = await readFile(new URL("../src/lib/bethagBackend.ts", import.meta.url), "utf8");
const start = backend.indexOf("export async function saveCondominiumWorkProgress(");
const end = backend.indexOf("\nexport async function ", start + 1);
assert.ok(start >= 0 && end > start, "backend SAL save function must exist");
const handler = backend.slice(start, end);
const lookupIndex = handler.indexOf("loadExistingWorkProgress(");
assert.ok(lookupIndex >= 0, "backend SAL save must use the fail-closed lookup helper");
for (const writeToken of [".insert(", ".upsert(", ".update("]) {
  const writeIndex = handler.indexOf(writeToken);
  assert.ok(writeIndex < 0 || lookupIndex < writeIndex,
    "existing SAL lookup must complete before any ledger, SAL or work mutation");
}
assert.doesNotMatch(handler, /const \{\s*data:\s*existingProgress\s*\}\s*=\s*await supabase\.from\("condominium_work_progress"\)/,
  "backend must not discard the existing SAL lookup error");

const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.equal(packageJson.scripts.test.split("scripts/test-work-progress-existing-read-fail-closed.mjs").length - 1, 1,
  "runtime regression must be registered exactly once in npm test");

console.log("PASS runtime: existing SAL lookup errors fail closed before ledger, SAL or work writes; existing accounting links are preserved.");
