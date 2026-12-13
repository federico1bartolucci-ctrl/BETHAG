import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { getPortalRegistrationRequestsForWorkspace, loadPortalRegistrationRequests, startPortalRegistrationRequestLoad } from "../src/lib/portalRegistrationRequestPagination.ts";

const source = await readFile(new URL("../src/main.tsx", import.meta.url), "utf8");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const start = source.indexOf("const task = startPortalRegistrationRequestLoad({");
const end = source.indexOf("return () => { task.cancel(); };", start);
assert.ok(start >= 0 && end > start, "registration-request loading effect must use the workspace-scoped loader");
const effect = source.slice(start, end);
assert.match(effect, /load:\s*\(\)\s*=>\s*loadPortalRegistrationRequests\(supabase, workspaceId\)/, "admin registration request list must use the captured workspace ID");
assert.match(effect, /onSnapshot:\s*setRegistrationRequestsSnapshot/, "loaded rows must be stored with their workspace context");
assert.match(effect, /onError:/, "failed loads must be handled without retaining old workspace rows");
assert.match(source, /const registrationRequests = getPortalRegistrationRequestsForWorkspace\(/, "visible rows must be gated by the current workspace during render");
assert.match(source, /setRegistrationRequestsSnapshot\(null\)/, "non-admin or unconfigured contexts must clear the request snapshot");
assert.doesNotMatch(effect, /supabase\s*\.from\("portal_registration_requests"\)/, "effect must not retain unpaginated direct list queries");
assert.equal((packageJson.scripts.test.match(/test-portal-registration-request-pagination\.mjs/g) || []).length, 1, "regression test must be registered exactly once in npm test");

function compareIds(left, right) {
  if (typeof left === "number" && typeof right === "number") return left - right;
  const a = String(left);
  const b = String(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortByCreatedAt(rows) {
  return rows.slice().sort((a, b) =>
    String(b.created_at || "").localeCompare(String(a.created_at || "")) ||
    compareIds(a.id, b.id)
  );
}

function mockClient({
  assignedRows = [],
  unassignedRows = [],
  condominiumRows = [],
  insertBeforeAssignedPage = null,
  insertRows = [],
  deleteBeforeAssignedPage = null,
  deleteIds = [],
  failAssignedPage = null,
  invalidAssignedPage = null,
  failCondominiumPage = null,
  invalidCondominiumPage = null,
} = {}) {
  const records = { assigned: assignedRows.slice(), unassigned: unassignedRows.slice(), condominiums: condominiumRows.slice() };
  const requests = [];
  const pageNumbers = { assigned: 0, unassigned: 0, condominiums: 0 };
  const client = {
    from(table) {
      const state = { table, workspace: undefined, statuses: undefined, archivedAt: undefined, orders: [], idCursor: null };
      const kind = () => table === "condominiums" ? "condominiums" : state.workspace === null ? "unassigned" : "assigned";
      const query = {
        select() { return query; },
        eq(column, value) { if (column === "workspace_id") state.workspace = value; return query; },
        is(column, value) {
          if (column === "workspace_id") state.workspace = value;
          if (column === "archived_at") state.archivedAt = value;
          return query;
        },
        in(column, value) { if (column === "status") state.statuses = value; return query; },
        order(column, options) { state.orders.push([column, options]); return query; },
        gt(column, value) { if (column === "id") state.idCursor = value; return query; },
        range(from, to) {
          const requestKind = kind();
          const pageNumber = ++pageNumbers[requestKind];
          if (requestKind === "assigned" && pageNumber === insertBeforeAssignedPage) {
            records.assigned.push(...insertRows);
          }
          if (requestKind === "assigned" && pageNumber === deleteBeforeAssignedPage) {
            for (const id of deleteIds) {
              const index = records.assigned.findIndex((row) => row.id === id);
              if (index >= 0) records.assigned.splice(index, 1);
            }
          }
          requests.push({
            table,
            workspace: state.workspace,
            archivedAt: state.archivedAt,
            statuses: state.statuses,
            orders: state.orders.slice(),
            cursor: state.idCursor,
            from,
            to,
            kind: requestKind,
            pageNumber,
          });
          if (
            (requestKind === "assigned" && pageNumber === failAssignedPage) ||
            (requestKind === "condominiums" && pageNumber === failCondominiumPage)
          ) {
            return Promise.resolve({ data: null, error: new Error("page failed") });
          }
          if (
            (requestKind === "assigned" && pageNumber === invalidAssignedPage) ||
            (requestKind === "condominiums" && pageNumber === invalidCondominiumPage)
          ) {
            return Promise.resolve({ data: null, error: null });
          }

          let rows = records[requestKind];
          if (requestKind === "condominiums") {
            rows = rows.filter((row) =>
              (state.workspace === undefined || row.workspace_id === state.workspace) &&
              (state.archivedAt === undefined || row.archived_at === state.archivedAt)
            );
          } else {
            rows = rows.filter((row) => state.statuses?.includes(row.status));
          }
          rows = rows
            .filter((row) => state.idCursor === null || compareIds(row.id, state.idCursor) > 0)
            .sort((a, b) => compareIds(a.id, b.id));
          return Promise.resolve({ data: rows.slice(from, to + 1), error: null });
        },
      };
      return query;
    },
  };
  return { client, requests, records };
}

// Reproduce the former offset implementation, including a mutation between pages.
async function loadLegacyOffsetRows(initialRows, { insertBeforePage = null, inserts = [], deleteBeforePage = null, deleteIds = [] } = {}) {
  const records = initialRows.slice();
  const rows = [];
  for (let offset = 0, pageNumber = 1; ; offset += 1000, pageNumber += 1) {
    if (pageNumber === insertBeforePage) records.push(...inserts);
    if (pageNumber === deleteBeforePage) {
      for (const id of deleteIds) {
        const index = records.findIndex((row) => row.id === id);
        if (index >= 0) records.splice(index, 1);
      }
    }
    const page = sortByCreatedAt(records).slice(offset, offset + 1000);
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}

const firstAssigned = Array.from({ length: 1000 }, (_, index) => ({
  id: `assigned-${String(index).padStart(4, "0")}`,
  workspace_id: "workspace-1",
  status: "pending",
  created_at: "2026-11-01T00:00:00Z",
}));
const secondAssigned = [
  { id: "assigned-1000", workspace_id: "workspace-1", status: "pending", created_at: "2026-11-03T00:00:00Z" },
  { id: "assigned-1001", workspace_id: "workspace-1", status: "email_mismatch", created_at: "2026-11-03T00:00:00Z" },
];
const unassigned = [
  { id: "unassigned-0001", workspace_id: null, condominium_name: "Condominio A", status: "pending", created_at: "2026-11-04T00:00:00Z" },
];
const { client, requests } = mockClient({
  assignedRows: [...firstAssigned, ...secondAssigned],
  unassignedRows: unassigned,
  condominiumRows: [{ id: "condo-1", workspace_id: "workspace-1", name: "Condominio A", archived_at: null }],
});
const rows = await loadPortalRegistrationRequests(client, "workspace-1");
assert.equal(rows.length, 1003, "assigned requests beyond the 1,000-row cap and unassigned requests must be retained");
assert.deepEqual(requests.filter((r) => r.kind === "assigned").map(({ from, to }) => [from, to]), [[0, 999], [0, 999]], "assigned requests must use bounded keyset pages");
assert.deepEqual(requests.filter((r) => r.kind === "unassigned").map(({ from, to }) => [from, to]), [[0, 999]], "unassigned requests must paginate independently");
const assignedPages = requests.filter((r) => r.kind === "assigned");
assert.equal(assignedPages[0].workspace, "workspace-1", "assigned requests must stay workspace-scoped");
assert.deepEqual(assignedPages[0].statuses, ["pending", "email_mismatch"], "only actionable statuses should load");
assert.deepEqual(assignedPages[0].orders, [["id", { ascending: true }]], "assigned pagination must use immutable ID ordering");
assert.equal(assignedPages[0].cursor, null);
assert.equal(assignedPages[1].cursor, "assigned-0999", "the next page must continue strictly after the last ID");
const unassignedFirst = requests.find((r) => r.kind === "unassigned");
assert.equal(unassignedFirst.workspace, null, "unassigned query must preserve its null-workspace scope");
const condominiumPage = requests.find((r) => r.kind === "condominiums");
assert.equal(condominiumPage.workspace, undefined, "RLS-visible active condominium names must be read across managed workspaces to detect ambiguous names");
assert.equal(condominiumPage.archivedAt, null, "archived condominiums must not make unrelated unassigned requests visible");
assert.deepEqual(condominiumPage.orders, [["id", { ascending: true }]], "workspace condominium names must use bounded keyset pagination");
assert.deepEqual(unassignedFirst.orders, [["id", { ascending: true }]], "unassigned pagination must use immutable ID ordering");
assert.equal(rows[0].id, "unassigned-0001", "combined requests must remain newest first");
assert.equal(rows[1].id, "assigned-1000", "newer assigned requests must precede older ones");
assert.equal(rows[2].id, "assigned-1001", "equal timestamps must have deterministic ID ordering");

// Reproduce the old offset drift: a new request inserted before page two duplicates an already-read row.
const originalRows = Array.from({ length: 1001 }, (_, index) => ({
  id: `assigned-${String(index).padStart(4, "0")}`,
  workspace_id: "workspace-1",
  status: "pending",
  created_at: "2026-11-01T00:00:00Z",
}));
const concurrentInsert = {
  id: "assigned-0500a",
  workspace_id: "workspace-1",
  status: "pending",
  created_at: "2026-11-02T00:00:00Z",
};
const legacyInsertRows = await loadLegacyOffsetRows(originalRows, {
  insertBeforePage: 2,
  inserts: [concurrentInsert],
});
const legacyInsertIds = legacyInsertRows.map((row) => row.id);
assert.equal(legacyInsertIds.filter((id) => id === "assigned-0999").length, 2,
  "legacy offset paging must reproduce a duplicate after a new request shifts the prefix");

const keysetInsert = mockClient({
  assignedRows: originalRows,
  insertBeforeAssignedPage: 2,
  insertRows: [concurrentInsert],
});
const keysetInsertRows = await loadPortalRegistrationRequests(keysetInsert.client, "workspace-1");
const keysetInsertIds = keysetInsertRows.map((row) => row.id);
assert.equal(keysetInsertIds.length, originalRows.length,
  "keyset paging must preserve the original request set when a new request is inserted before the cursor");
assert.equal(new Set(keysetInsertIds).size, originalRows.length,
  "keyset paging must not duplicate original requests after concurrent insertion");
assert.ok(originalRows.every((row) => keysetInsertIds.filter((id) => id === row.id).length === 1));
assert.ok(!keysetInsertIds.includes(concurrentInsert.id),
  "an insert behind the immutable cursor is deferred to the next refresh rather than shifting existing pages");

// Reproduce the old offset omission after a request is removed from the first page.
const legacyDeleteRows = await loadLegacyOffsetRows(originalRows, {
  deleteBeforePage: 2,
  deleteIds: ["assigned-0000"],
});
assert.ok(!legacyDeleteRows.some((row) => row.id === "assigned-1000"),
  "legacy offset paging must reproduce an omitted request after a prior row is removed");
const keysetDelete = mockClient({
  assignedRows: originalRows,
  deleteBeforeAssignedPage: 2,
  deleteIds: ["assigned-0000"],
});
const keysetDeleteRows = await loadPortalRegistrationRequests(keysetDelete.client, "workspace-1");
const keysetDeleteIds = keysetDeleteRows.map((row) => row.id);
assert.equal(keysetDeleteIds.length, originalRows.length,
  "keyset paging must preserve the already-read page and still reach the final unread request after deletion");
assert.equal(new Set(keysetDeleteIds).size, originalRows.length);
assert.ok(keysetDeleteIds.includes("assigned-1000"));

// A failed later page must reject instead of silently omitting requests.
const failing = mockClient({
  assignedRows: [...firstAssigned, ...secondAssigned],
  unassignedRows: unassigned,
  failAssignedPage: 2,
});
await assert.rejects(
  loadPortalRegistrationRequests(failing.client, "workspace-1"),
  /page failed/,
  "a failed later page must reject instead of silently omitting requests",
);

// A successful SELECT must return an array; null data is not an empty result.
const malformed = mockClient({
  assignedRows: firstAssigned,
  invalidAssignedPage: 1,
});
await assert.rejects(
  loadPortalRegistrationRequests(malformed.client, "workspace-1"),
  /Pagina richieste portale non valida/,
  "a malformed successful page must fail closed",
);

console.log("Portal-registration request keyset pagination and concurrent-mutation regressions passed.");

// Workspace-context isolation for the administrator registration-request panel.
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const workspaceA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const workspaceB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const workspaceC = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const requestA = { id: "request-a", workspace_id: workspaceA, status: "pending" };
const requestB = { id: "request-b", workspace_id: workspaceB, status: "pending" };
let snapshot = { workspaceId: workspaceA, rows: [requestA] };
const loadErrors = [];

const delayedB = deferred();
const workspaceBLoad = startPortalRegistrationRequestLoad({
  workspaceId: workspaceB,
  load: () => delayedB.promise,
  onSnapshot: (next) => { snapshot = next; },
  onError: (error) => { loadErrors.push(error); },
});
assert.deepEqual(snapshot, { workspaceId: workspaceB, rows: [] },
  "switching workspaces must synchronously clear the previous workspace's rows");
assert.deepEqual(getPortalRegistrationRequestsForWorkspace(snapshot, workspaceB, true), [],
  "the new workspace must show no old rows while its request is pending");
assert.deepEqual(getPortalRegistrationRequestsForWorkspace(snapshot, workspaceA, true), [],
  "the previous workspace's rows must be hidden immediately after the context changes");
assert.deepEqual(getPortalRegistrationRequestsForWorkspace(snapshot, workspaceB, false), [],
  "non-administrators must never receive registration-request rows");

delayedB.resolve([requestB]);
await workspaceBLoad.promise;
assert.deepEqual(getPortalRegistrationRequestsForWorkspace(snapshot, workspaceB, true), [requestB],
  "only the completed current-workspace result may become visible");

// A late response from a cancelled workspace-A request must not overwrite B.
const delayedA = deferred();
const workspaceALoad = startPortalRegistrationRequestLoad({
  workspaceId: workspaceA,
  load: () => delayedA.promise,
  onSnapshot: (next) => { snapshot = next; },
  onError: (error) => { loadErrors.push(error); },
});
workspaceALoad.cancel();
const delayedBRefresh = deferred();
const workspaceBRefresh = startPortalRegistrationRequestLoad({
  workspaceId: workspaceB,
  load: () => delayedBRefresh.promise,
  onSnapshot: (next) => { snapshot = next; },
  onError: (error) => { loadErrors.push(error); },
});
delayedA.resolve([requestA]);
await workspaceALoad.promise;
assert.deepEqual(snapshot, { workspaceId: workspaceB, rows: [] },
  "a late cancelled response must not restore rows from the previous workspace");
delayedBRefresh.resolve([requestB]);
await workspaceBRefresh.promise;
assert.deepEqual(getPortalRegistrationRequestsForWorkspace(snapshot, workspaceB, true), [requestB]);

const failedLoad = deferred();
const workspaceCLoad = startPortalRegistrationRequestLoad({
  workspaceId: workspaceC,
  load: () => failedLoad.promise,
  onSnapshot: (next) => { snapshot = next; },
  onError: (error) => { loadErrors.push(error); },
});
assert.deepEqual(snapshot, { workspaceId: workspaceC, rows: [] },
  "a failed workspace refresh must start from an empty snapshot");
failedLoad.reject(new Error("workspace C request failed"));
await workspaceCLoad.promise;
assert.deepEqual(snapshot, { workspaceId: workspaceC, rows: [] },
  "a failed refresh must leave the current workspace empty, not retain another workspace's data");
assert.equal(loadErrors.length, 1);
console.log("Portal-registration workspace-context isolation regression: PASS");


// RLS can expose unassigned requests for every workspace managed by the same user.
// The client must show only unique condominium-name matches for the active workspace.
const rlsVisibleUnassigned = [
  { id: "unassigned-a", workspace_id: null, condominium_name: "  CONDOMINIO A ", status: "pending", created_at: "2026-11-05T00:00:00Z" },
  { id: "unassigned-b", workspace_id: null, condominium_name: "Condominio B", status: "pending", created_at: "2026-11-06T00:00:00Z" },
  { id: "unassigned-archived", workspace_id: null, condominium_name: "Condominio C", status: "pending", created_at: "2026-11-07T00:00:00Z" },
  { id: "unassigned-unmatched", workspace_id: null, condominium_name: "Condominio D", status: "pending", created_at: "2026-11-08T00:00:00Z" },
  { id: "unassigned-e", workspace_id: null, condominium_name: "Condominio E", status: "pending", created_at: "2026-11-09T00:00:00Z" },
];
const multiWorkspaceCondominiums = [
  { id: "condo-a", workspace_id: "workspace-1", name: "Condominio A", archived_at: null },
  { id: "condo-a-duplicate", workspace_id: "workspace-1", name: "Condominio A", archived_at: null },
  { id: "condo-b", workspace_id: "workspace-2", name: "Condominio B", archived_at: null },
  { id: "condo-a-duplicate-other-workspace", workspace_id: "workspace-2", name: "Condominio A", archived_at: null },
  { id: "condo-c-archived", workspace_id: "workspace-1", name: "Condominio C", archived_at: "2026-10-01T00:00:00Z" },
  { id: "condo-e", workspace_id: "workspace-1", name: "Condominio E", archived_at: null },
];
assert.ok(rlsVisibleUnassigned.some((row) => row.id === "unassigned-b"),
  "the fixture reproduces an RLS-visible request belonging only to another managed workspace");
const scopedClient = mockClient({
  unassignedRows: rlsVisibleUnassigned,
  condominiumRows: multiWorkspaceCondominiums,
});
const scopedRows = await loadPortalRegistrationRequests(scopedClient.client, "workspace-1");
assert.deepEqual(scopedRows.map((row) => row.id), ["unassigned-e"],
  "workspace A must see only unassigned requests whose condominium name is unique to workspace A");
assert.ok(!scopedRows.some((row) => row.id === "unassigned-a"),
  "a same-name ambiguous request must not be exposed in workspace A");
assert.ok(!scopedRows.some((row) => row.id === "unassigned-b"),
  "a request matching only workspace B must not appear in workspace A's panel");
assert.ok(!scopedRows.some((row) => row.id === "unassigned-archived"),
  "an archived condominium must not expose its old unassigned request");
assert.ok(!scopedRows.some((row) => row.id === "unassigned-unmatched"),
  "an unassigned request with no active condominium match must remain hidden");

// A request matching a condominium name in multiple managed workspaces must be hidden in both.
const workspaceBScoped = await loadPortalRegistrationRequests(
  mockClient({
    unassignedRows: rlsVisibleUnassigned,
    condominiumRows: multiWorkspaceCondominiums,
  }).client,
  "workspace-2",
);
assert.deepEqual(workspaceBScoped.map((row) => row.id), ["unassigned-b"],
  "workspace B sees only its unique condominium-name match; the ambiguous A request remains hidden");

// If the selected workspace's condominium scope cannot be read, fail closed.
const condominiumScopeFailure = mockClient({
  unassignedRows: rlsVisibleUnassigned,
  condominiumRows: multiWorkspaceCondominiums,
  failCondominiumPage: 1,
});
await assert.rejects(
  loadPortalRegistrationRequests(condominiumScopeFailure.client, "workspace-1"),
  /page failed/,
  "a failed workspace-condominium query must not fall back to the broader RLS-visible unassigned set",
);
const malformedCondominiumScope = mockClient({
  unassignedRows: rlsVisibleUnassigned,
  condominiumRows: multiWorkspaceCondominiums,
  invalidCondominiumPage: 1,
});
await assert.rejects(
  loadPortalRegistrationRequests(malformedCondominiumScope.client, "workspace-1"),
  /Pagina richieste portale non valida/,
  "a malformed workspace-condominium page must fail closed",
);

console.log("Portal-registration unassigned-request workspace-scope regression: PASS");


// The assigned and unassigned queries are independent snapshots. If a request is
// reassigned while the two queries are in flight, both snapshots can contain its ID.
const reassignedRequestId = "request-reassigned-during-load";
const reassignmentRace = mockClient({
  assignedRows: [{
    id: reassignedRequestId,
    workspace_id: "workspace-1",
    status: "pending",
    condominium_name: "Condominio A",
    created_at: "2026-11-09T00:00:00Z",
  }],
  unassignedRows: [{
    id: reassignedRequestId,
    workspace_id: null,
    status: "pending",
    condominium_name: "Condominio A",
    created_at: "2026-11-09T00:00:00Z",
  }],
  condominiumRows: [{
    id: "condo-race",
    workspace_id: "workspace-1",
    name: "Condominio A",
    archived_at: null,
  }],
});
const reassignmentRaceRows = await loadPortalRegistrationRequests(
  reassignmentRace.client,
  "workspace-1",
);
assert.equal(
  reassignmentRaceRows.filter((row) => row.id === reassignedRequestId).length,
  1,
  "a request returned by both independent workspace queries must appear only once",
);
assert.equal(
  reassignmentRaceRows.find((row) => row.id === reassignedRequestId)?.workspace_id,
  "workspace-1",
  "when snapshots disagree, the row assigned to the selected workspace must take precedence",
);

console.log("Portal-registration concurrent reassignment deduplication regression: PASS");
