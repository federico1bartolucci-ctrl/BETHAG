import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadWorkspaceSuppliers } from "../src/lib/workspaceSupplierHydration.mjs";

function mockClient(initialRows, { insertBeforePage = null, inserts = [], deleteBeforePage = null, deleteIds = [], errorPage = -1, nullDataPage = -1 } = {}) {
  const records = initialRows.map((row) => ({ ...row }));
  const calls = [];
  let page = 0;
  const client = {
    from(table) {
      const state = { table, workspaceId: null, cursor: null, orders: [] };
      const query = {
        select(columns) { state.select = columns; return query; },
        eq(column, value) { if (column === "workspace_id") state.workspaceId = value; return query; },
        order(column, options) { state.orders.push([column, options]); return query; },
        gt(column, value) { if (column === "id") state.cursor = value; return query; },
        range(from, to) {
          page += 1;
          calls.push({ ...state, orders: state.orders.slice(), from, to, page });
          if (page === insertBeforePage) records.push(...inserts.map((row) => ({ ...row })));
          if (page === deleteBeforePage) {
            for (const id of deleteIds) {
              const index = records.findIndex((row) => row.id === id);
              if (index >= 0) records.splice(index, 1);
            }
          }
          if (page === errorPage) return Promise.resolve({ data: null, error: new Error("page failure") });
          if (page === nullDataPage) return Promise.resolve({ data: null, error: null });
          const filtered = records
            .filter((row) => row.workspace_id === state.workspaceId)
            .filter((row) => state.cursor === null || String(row.id) > String(state.cursor))
            .sort((a, b) => String(a.id).localeCompare(String(b.id)));
          return Promise.resolve({ data: filtered.slice(0, to - from + 1), error: null });
        },
      };
      return query;
    },
  };
  return { client, records, calls };
}

const originals = Array.from({ length: 1001 }, (_, id) => ({
  id: String(id).padStart(4, "0"),
  workspace_id: "workspace-a",
  name: "Supplier " + String(1001 - id).padStart(4, "0"),
}));
const paginated = mockClient(originals);
const result = await loadWorkspaceSuppliers(paginated.client, "workspace-a");
assert.equal(result.error, null);
assert.equal(result.data.length, 1001);
assert.deepEqual(paginated.calls.map(({ from, to }) => [from, to]), [[0, 999], [0, 999]]);
assert.deepEqual(paginated.calls.map(({ cursor }) => cursor), [null, "0999"]);
assert.deepEqual(paginated.calls[0].orders, [["id", { ascending: true }]]);
assert.equal(result.data[0].name, "Supplier 0001");
assert.equal(result.data.at(-1).name, "Supplier 1001");

const inserts = [
  { id: "0000a", workspace_id: "workspace-a", name: "A new supplier" },
  { id: "2000", workspace_id: "workspace-a", name: "Later supplier" },
];
const insertRun = mockClient(originals, { insertBeforePage: 2, inserts });
const inserted = await loadWorkspaceSuppliers(insertRun.client, "workspace-a");
assert.equal(inserted.data.length, 1002);
assert.equal(new Set(inserted.data.map((row) => row.id)).size, 1002);
assert.ok(!inserted.data.some((row) => row.id === "0000a"));
assert.ok(inserted.data.some((row) => row.id === "2000"));

const deleteRun = mockClient(originals, { deleteBeforePage: 2, deleteIds: ["0000", "0001"] });
const deleted = await loadWorkspaceSuppliers(deleteRun.client, "workspace-a");
assert.deepEqual(new Set(deleted.data.map((row) => row.id)), new Set(originals.map((row) => row.id)));

const failedPage = mockClient(originals, { errorPage: 2 });
const failure = await loadWorkspaceSuppliers(failedPage.client, "workspace-a");
assert.equal(failure.data, null);
assert.match(failure.error.message, /page failure/);
const nullData = mockClient(originals, { nullDataPage: 1 });
const malformed = await loadWorkspaceSuppliers(nullData.client, "workspace-a");
assert.equal(malformed.data, null);
assert.match(malformed.error.message, /non-array page/);

const nullNameRun = mockClient([
  { id: "0001", workspace_id: "workspace-a", name: null },
  { id: "0002", workspace_id: "workspace-a", name: "Named supplier" },
]);
const nullNameResult = await loadWorkspaceSuppliers(nullNameRun.client, "workspace-a");
assert.deepEqual(nullNameResult.data.map((row) => row.id), ["0002", "0001"],
  "unnamed suppliers must remain after named suppliers, matching ascending database NULL ordering");

const empty = mockClient([]);
assert.deepEqual(await loadWorkspaceSuppliers(empty.client, "workspace-a"), { data: [], error: null });
await assert.rejects(() => loadWorkspaceSuppliers(paginated.client, "workspace-a", 1001), RangeError);
const invalidContext = await loadWorkspaceSuppliers(paginated.client, " ");
assert.equal(invalidContext.data, null);
assert.match(invalidContext.error.message, /requires a client and workspace ID/);

const backend = await readFile("src/lib/bethagBackend.ts", "utf8");
const packageJson = JSON.parse(await readFile("package.json", "utf8"));
const stateStart = backend.indexOf("export async function loadBackendState");
const stateEnd = backend.indexOf("export async function ", stateStart + 1);
const stateBlock = backend.slice(stateStart, stateEnd > stateStart ? stateEnd : undefined);
assert.ok(stateStart >= 0, "Backend state loader exists");
assert.match(backend, /import\s*\{\s*loadWorkspaceSuppliers\s*\}\s*from\s*["']\.\/workspaceSupplierHydration\.mjs["']/);
assert.match(stateBlock, /loadWorkspaceSuppliers\(supabase,\s*workspaceId\)/);
assert.doesNotMatch(stateBlock, /supabase\.from\(["']suppliers["']\)\.select\(["']\*["']\)\.eq\(["']workspace_id["']/);
assert.match(packageJson.scripts.test, /test-workspace-supplier-hydration-pagination\.mjs/);
console.log("Workspace suppliers immutable-ID keyset pagination runtime regression: PASS");
