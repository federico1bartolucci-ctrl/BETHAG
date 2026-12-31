import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadWorkspaceMillesimalValues } from "../src/lib/accountingMillesimalValuePagination.mjs";

function mockClient(initialRows, { insertBeforePage = null, inserts = [], deleteBeforePage = null, deleteIds = [], updateBeforePage = null, updates = [], errorPage = null } = {}) {
  const records = initialRows.map((row) => ({ ...row }));
  const calls = [];
  let page = 0;
  const client = {
    from(table) {
      const state = { table, workspaceId: null, cursor: null, orders: [] };
      const query = {
        select(columns) { state.columns = columns; return query; },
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
          if (page === updateBeforePage) {\n            for (const update of updates) {\n              const { id, ...changes } = update;\n              const row = records.find((item) => item.id === id);\n              if (row) Object.assign(row, changes);\n            }\n          }\n          if (page === errorPage) return Promise.resolve({ data: null, error: new Error("second-page failure") });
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
  return { client, calls };
}

const originals = Array.from({ length: 1001 }, (_, index) => ({
  id: "value-" + String(index).padStart(4, "0"),
  workspace_id: "workspace-a",
  table_id: "table-" + String(Math.floor(index / 100)).padStart(2, "0"),
  unit_id: "unit-" + String(index).padStart(4, "0"),
  value: index,
}));
const paginated = mockClient(originals);
const result = await loadWorkspaceMillesimalValues(paginated.client, "workspace-a");
assert.equal(result.data.length, 1001);
assert.deepEqual(paginated.calls.map(({ from, to }) => [from, to]), [[0, 999], [0, 999]]);
assert.deepEqual(paginated.calls.map(({ cursor }) => cursor), [null, "value-0999"]);
assert.deepEqual(paginated.calls[0].orders, [["id", { ascending: true }]]);
assert.equal(result.data[0].id, "value-0000");
assert.equal(result.data.at(-1).id, "value-1000");

const inserts = [
  { id: "value-0000a", workspace_id: "workspace-a", table_id: "table-new", unit_id: "unit-new", value: 1002 },
  { id: "value-2000", workspace_id: "workspace-a", table_id: "table-later", unit_id: "unit-later", value: 1003 },
];
const insertRun = mockClient(originals, { insertBeforePage: 2, inserts });
const inserted = await loadWorkspaceMillesimalValues(insertRun.client, "workspace-a");
assert.equal(new Set(inserted.data.map((row) => row.id)).size, 1002);
assert.ok(!inserted.data.some((row) => row.id === "value-0000a"), "insert behind the immutable cursor is outside this hydration snapshot");
assert.ok(inserted.data.some((row) => row.id === "value-2000"));

const deleteRun = mockClient(originals, { deleteBeforePage: 2, deleteIds: ["value-0000", "value-0001"] });
const deleted = await loadWorkspaceMillesimalValues(deleteRun.client, "workspace-a");
assert.deepEqual(new Set(deleted.data.map((row) => row.id)), new Set(originals.map((row) => row.id)));

const updateRun = mockClient(originals, {
  updateBeforePage: 2,
  updates: [
    { id: "value-0000", table_id: "table-z", unit_id: "unit-z" },
    { id: "value-1000", table_id: "table-a", unit_id: "unit-a" },
  ],
});
const updated = await loadWorkspaceMillesimalValues(updateRun.client, "workspace-a");
assert.equal(updated.data.length, 1001, "mutable display columns must not shift the immutable ID cursor");
assert.equal(new Set(updated.data.map((row) => row.id)).size, 1001);
assert.ok(originals.every((row) => updated.data.some((item) => item.id === row.id)));
for (let index = 1; index < updated.data.length; index += 1) {
  const previous = updated.data[index - 1];
  const current = updated.data[index];
  const ordered = previous.table_id < current.table_id ||
    (previous.table_id === current.table_id && (previous.unit_id < current.unit_id ||
      (previous.unit_id === current.unit_id && previous.id <= current.id)));
  assert.ok(ordered, "final results must retain table/unit/id presentation order");
}

const failing = mockClient(originals, { errorPage: 2 });
await assert.rejects(loadWorkspaceMillesimalValues(failing.client, "workspace-a"), /second-page failure/);
const empty = mockClient([]);
assert.deepEqual(await loadWorkspaceMillesimalValues(empty.client, "workspace-a"), { data: [], error: null });
await assert.rejects(loadWorkspaceMillesimalValues(paginated.client, "workspace-a", 1001), RangeError);
await assert.rejects(loadWorkspaceMillesimalValues(paginated.client, ""), /workspace ID/);

const source = await readFile("src/AccountingPage.tsx", "utf8");
const packageJson = JSON.parse(await readFile("package.json", "utf8"));
const loadStart = source.indexOf("async function load()");
const loadEnd = source.indexOf("useEffect(() => {", loadStart);
assert.ok(loadStart >= 0 && loadEnd > loadStart);
const loadHandler = source.slice(loadStart, loadEnd);
assert.match(loadHandler, /loadWorkspaceMillesimalValues\(supabase, workspaceId\)/);
assert.doesNotMatch(loadHandler, /\.from\(["']condominium_millesimal_values["']\)[\s\S]*?\.eq\(["']workspace_id["'],\s*workspaceId\)/);
assert.ok(packageJson.scripts.test.includes("test-accounting-millesimal-values-pagination.mjs"));
console.log("Accounting millesimal-values immutable-ID keyset pagination regression: PASS");
