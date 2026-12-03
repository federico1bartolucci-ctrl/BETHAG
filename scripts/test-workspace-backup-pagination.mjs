import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadPaginatedWorkspaceRows, loadPaginatedRowsByInFilter } from "../src/lib/paginatedWorkspaceRows.ts";

const source = await readFile("src/main.tsx", "utf8");
const packageJson = JSON.parse(await readFile("package.json", "utf8"));
const start = source.indexOf("const exportWorkspaceBackup = async () => {");
const end = source.indexOf("/* =======================================================\n     CONDOMINI", start);
assert.ok(start >= 0 && end > start, "workspace backup export must exist");
const exportFn = source.slice(start, end);
assert.ok(exportFn.includes('const orderBy = table === "workspace_members" ? "user_id" : "id"'));
assert.ok(exportFn.includes("loadPaginatedWorkspaceRows(supabase, profile.workspaceId, table, orderBy, null)"));
assert.ok(!exportFn.includes('.from(table).select("*").eq("workspace_id", profile.workspaceId)'));
assert.ok(packageJson.scripts.test.includes("test-workspace-backup-pagination.mjs"));

function mockClient(pages, { errorOffset = null, nullOffset = null } = {}) {
  const requests = [];
  const client = { from(table) {
    const state = { table, filters: [], orders: [] };
    const query = {
      select(columns) { state.columns = columns; return query; },
      eq(column, value) { state.filters.push([column, value]); return query; },
      in(column, values) { state.filters.push(["in", column, values]); return query; },
      order(column, options) { state.orders.push([column, options]); return query; },
      range(from, to) {
        requests.push({ ...state, from, to });
        if (from === errorOffset) return Promise.resolve({ data: null, error: new Error("page failed") });
        if (from === nullOffset) return Promise.resolve({ data: null, error: null });
        return Promise.resolve({ data: pages.get(from) ?? [], error: null });
      },
    };
    return query;
  }};
  return { client, requests };
}
const firstPage = Array.from({ length: 1000 }, (_, i) => ({ id: String(i) }));
const nextPage = [{ id: "1000" }, { id: "1001" }];
const { client, requests } = mockClient(new Map([[0, firstPage], [1000, nextPage]]));
const exportedRows = await loadPaginatedWorkspaceRows(client, "workspace-1", "condominium_ledger_entries", "id", null);
assert.equal(exportedRows.length, 1002);
assert.deepEqual(requests.map(({ from, to }) => [from, to]), [[0, 999], [1000, 1999]]);
assert.deepEqual(requests[0].orders, [["id", { ascending: true }]]);
const memberMock = mockClient(new Map([[0, [{ user_id: "member-1" }]]]));
await loadPaginatedWorkspaceRows(memberMock.client, "workspace-1", "workspace_members", "user_id", null);
assert.deepEqual(memberMock.requests[0].orders, [["user_id", { ascending: true }]]);
const failingMock = mockClient(new Map([[0, firstPage]]), { errorOffset: 1000 });
await assert.rejects(loadPaginatedWorkspaceRows(failingMock.client, "workspace-1", "documents", "id", null), /page failed/);

// A successful PostgREST collection SELECT must return an array; null is not an empty page.
const malformedWorkspacePage = mockClient(new Map(), { nullOffset: 0 });
await assert.rejects(
  loadPaginatedWorkspaceRows(malformedWorkspacePage.client, "workspace-1", "documents", "id", null),
  /Pagina workspace non valida/
);
assert.equal(malformedWorkspacePage.requests.length, 1, "malformed workspace page must stop pagination immediately");

const malformedInFilterPage = mockClient(new Map(), { nullOffset: 0 });
await assert.rejects(
  loadPaginatedRowsByInFilter(malformedInFilterPage.client, "condominium_members", "condominium_id", ["condo-1"]),
  /Pagina workspace non valida/
);
assert.equal(malformedInFilterPage.requests.length, 1, "malformed parent-scoped page must stop pagination immediately");

const legitimateEmptyPage = mockClient(new Map([[0, []]]));
assert.deepEqual(await loadPaginatedWorkspaceRows(legitimateEmptyPage.client, "workspace-1", "documents", "id", null), []);
console.log("Workspace-backup pagination regression checks passed, including fail-closed null-data handling.");
