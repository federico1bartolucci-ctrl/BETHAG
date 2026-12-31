import assert from "node:assert/strict";
import { loadWorkspacePaginatedRows } from "../src/lib/accountingPagination.mjs";

function makeClient(initialRows, { insertBeforePage = null, inserts = [], deleteBeforePage = null, deleteIds = [], updateBeforePage = null, updates = [], failPage = null, nullDataPage = null } = {}) {
  const records = initialRows.map((row) => ({ ...row }));
  const requests = [];
  let pageNumber = 0;
  const client = {
    from(table) {
      const state = { table, workspaceId: null, orders: [], select: null, cursor: null };
      const query = {
        select(columns) { state.select = columns; return query; },
        eq(column, value) { if (column === "workspace_id") state.workspaceId = value; return query; },
        order(column, options) { state.orders.push([column, options]); return query; },
        gt(column, value) { if (column === "id") state.cursor = value; return query; },
        range(from, to) {
          pageNumber += 1;
          requests.push({ ...state, orders: state.orders.slice(), from, to, pageNumber });
          if (pageNumber === insertBeforePage) records.push(...inserts.map((row) => ({ ...row })));
          if (pageNumber === deleteBeforePage) {
            for (const id of deleteIds) {
              const index = records.findIndex((row) => row.id === id);
              if (index >= 0) records.splice(index, 1);
            }
          }
          if (pageNumber === updateBeforePage) {
            for (const update of updates) {
              const { id, ...changes } = update;
              const row = records.find((item) => item.id === id);
              if (row) Object.assign(row, changes);
            }
          }
          if (pageNumber === failPage) return Promise.resolve({ data: null, error: new Error("page failure") });
          if (pageNumber === nullDataPage) return Promise.resolve({ data: null, error: null });
          const filtered = records
            .filter((row) => row.workspace_id === state.workspaceId)
            .filter((row) => state.cursor === null || (typeof row.id === "number" && typeof state.cursor === "number" ? row.id > state.cursor : String(row.id) > String(state.cursor)))
            .sort((a, b) => typeof a.id === "number" && typeof b.id === "number" ? a.id - b.id : String(a.id).localeCompare(String(b.id)));
          return Promise.resolve({ data: filtered.slice(0, to - from + 1), error: null });
        },
      };
      return query;
    },
  };
  return { client, records, requests };
}

const originals = Array.from({ length: 1001 }, (_, i) => ({
  id: "row-" + String(i).padStart(4, "0"),
  workspace_id: "workspace-1",
  due_date: i === 1000 ? "2026-02-01" : "2026-01-01",
  amount: 1,
}));
const foreign = [{ id: "foreign-1", workspace_id: "workspace-2", due_date: "2025-01-01", amount: 99 }];

const staticRun = makeClient([...originals, ...foreign]);
const result = await loadWorkspacePaginatedRows(staticRun.client, "table-a", "workspace-1", {
  orderBy: [{ column: "due_date", ascending: true }],
});
assert.equal(result.data.length, 1001);
assert.equal(result.data.reduce((sum, row) => sum + row.amount, 0), 1001);
assert.deepEqual(staticRun.requests.map(({ from, to }) => [from, to]), [[0, 999], [0, 999]]);
assert.deepEqual(staticRun.requests.map(({ cursor }) => cursor), [null, "row-0999"]);
assert.ok(staticRun.requests.every((request) => request.workspaceId === "workspace-1"));
assert.deepEqual(staticRun.requests[0].orders, [["id", { ascending: true }]]);
assert.equal(result.data[0].id, "row-0000");
assert.equal(result.data.at(-1).id, "row-1000");

// Inserts before the ID cursor are intentionally outside this in-progress snapshot;
// they cannot duplicate or displace already-read rows.
const inserts = [
  { id: "row-0000a", workspace_id: "workspace-1", due_date: "2025-12-01", amount: 2 },
  { id: "row-2000", workspace_id: "workspace-1", due_date: "2025-12-02", amount: 2 },
];
const insertRun = makeClient(originals, { insertBeforePage: 2, inserts });
const insertedResult = await loadWorkspacePaginatedRows(insertRun.client, "table-a", "workspace-1", { orderBy: [{ column: "due_date" }] });
const insertedIds = insertedResult.data.map((row) => row.id);
assert.equal(insertedIds.length, 1002);
assert.equal(new Set(insertedIds).size, insertedIds.length);
assert.ok(originals.every((row) => insertedIds.includes(row.id)));
assert.ok(!insertedIds.includes("row-0000a"));

// Deletes before the cursor do not shift page boundaries or omit unread rows.
const deleteRun = makeClient(originals, { deleteBeforePage: 2, deleteIds: ["row-0000", "row-0001"] });
const deletedResult = await loadWorkspacePaginatedRows(deleteRun.client, "table-a", "workspace-1", { orderBy: [{ column: "due_date" }] });
assert.equal(deletedResult.data.length, 1001);
assert.equal(new Set(deletedResult.data.map((row) => row.id)).size, 1001);
assert.deepEqual(new Set(deletedResult.data.map((row) => row.id)), new Set(originals.map((row) => row.id)));

// Editable business sort values may change during paging without changing cursor coverage.
const updateRun = makeClient(originals, {
  updateBeforePage: 2,
  updates: [{ id: "row-0000", due_date: "2027-01-01" }, { id: "row-1000", due_date: "2025-12-01" }],
});
const updatedResult = await loadWorkspacePaginatedRows(updateRun.client, "table-a", "workspace-1", { orderBy: [{ column: "due_date" }] });
assert.equal(updatedResult.data.length, 1001);
assert.equal(new Set(updatedResult.data.map((row) => row.id)).size, 1001);
assert.equal(updatedResult.data[0].id, "row-1000");
assert.equal(updatedResult.data.at(-1).id, "row-0000");

// Requested projection is preserved while helper-only ordering columns are stripped.
const projectionRun = makeClient([{ id: "projection-1", workspace_id: "workspace-1", due_date: "2026-01-01", name: "row" }]);
const projectionResult = await loadWorkspacePaginatedRows(projectionRun.client, "table-a", "workspace-1", {
  select: "name",
  orderBy: [{ column: "due_date" }],
  pageSize: 10,
});
assert.equal(projectionRun.requests[0].select, "name, due_date, id");
assert.deepEqual(projectionResult.data, [{ name: "row" }]);

const failing = makeClient(originals, { failPage: 2 });
await assert.rejects(loadWorkspacePaginatedRows(failing.client, "table-a", "workspace-1"), /page failure/);
const nullData = makeClient(originals, { nullDataPage: 1 });
await assert.rejects(loadWorkspacePaginatedRows(nullData.client, "table-a", "workspace-1"), /Pagina accounting non valida/);
await assert.rejects(loadWorkspacePaginatedRows(staticRun.client, "table-a", "", {}), /Workspace non disponibile/);
await assert.rejects(loadWorkspacePaginatedRows(staticRun.client, "table-a", "workspace-1", { pageSize: 1001 }), /Dimensione pagina non valida/);
await assert.rejects(loadWorkspacePaginatedRows(staticRun.client, "table-a", "workspace-1", { orderBy: [{ column: "due_date;drop" }] }), /Ordinamento accounting non valido/);
console.log("Accounting shared keyset pagination runtime checks passed.");
