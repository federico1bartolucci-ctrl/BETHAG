import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadWorkspaceKeysetRows } from "../src/lib/workspaceKeysetPagination.mjs";

function compareRows(a, b, column) {
  const av = a[column];
  const bv = b[column];
  if (av === null && bv !== null) return 1;
  if (av !== null && bv === null) return -1;
  if (av !== bv) return String(av ?? "").localeCompare(String(bv ?? ""));
  return a.id.localeCompare(b.id);
}

function createMock(initialRows, { insertBeforePage = null, insertedRows = [], deleteBeforePage = null, deleteIds = [], failPage = null } = {}) {
  const rows = initialRows.slice();
  const requests = [];
  let pageNumber = 0;
  const client = {
    from(table) {
      const state = { table, workspaceId: null, order: null, cursor: null, nullCursor: false, idCursor: null };
      const query = {
        select(columns) { state.columns = columns; return query; },
        eq(column, value) { if (column === "workspace_id") state.workspaceId = value; return query; },
        order(column, options) { if (column === "id") state.idOrder = options; else state.order = { column, options }; return query; },
        or(filter) { state.cursor = filter; return query; },
        is(column, value) { if (value === null) state.nullCursor = column; return query; },
        gt(column, value) { if (column === "id") state.idCursor = value; return query; },
        range(from, to) {
          pageNumber += 1;
          requests.push({ ...state, from, to, pageNumber });
          if (pageNumber === insertBeforePage) rows.push(...insertedRows);
          if (pageNumber === deleteBeforePage) {
            for (const id of deleteIds) {
              const index = rows.findIndex(row => row.id === id);
              if (index >= 0) rows.splice(index, 1);
            }
          }
          if (pageNumber === failPage) return Promise.resolve({ data: null, error: new Error("keyset page failure") });
          const filtered = rows.filter(row => row.workspace_id === state.workspaceId).filter(row => {
            if (state.nullCursor) return row[state.nullCursor] === null && row.id > state.idCursor;
            if (!state.cursor) return true;
            const match = state.cursor.match(/^([a-z_]+)\.gt\.([^,]+),and\(\1\.eq\.([^,]+),id\.gt\.([^)]+)\),\1\.is\.null$/);
            assert.ok(match, "cursor must include greater-than, equal+ID, and NULL tail predicates");
            const [, column, greaterValue, equalValue, greaterId] = match;
            return row[column] === null || String(row[column]) > greaterValue || (String(row[column]) === equalValue && row.id > greaterId);
          });
          const sorted = filtered.sort((a, b) => compareRows(a, b, state.order.column));
          return Promise.resolve({ data: sorted.slice(from, to + 1), error: null });
        },
      };
      return query;
    },
  };
  return { client, rows, requests };
}

const columns = ["start_date", "entry_date", "created_at", "created_at", "due_date", "created_at"];
const tables = [
  "condominium_fiscal_years",
  "condominium_ledger_entries",
  "condominium_funds",
  "condominium_expense_allocations",
  "condominium_tax_obligations",
  "condominium_legal_cases",
];

for (let tableIndex = 0; tableIndex < tables.length; tableIndex += 1) {
  const column = columns[tableIndex];
  const original = Array.from({ length: 1001 }, (_, index) => ({
    id: "row-" + String(index).padStart(4, "0"),
    workspace_id: "workspace-a",
    [column]: new Date(Date.UTC(2024, 0, 1 + Math.floor(index / 3))).toISOString().slice(0, 10),
  }));
  const insertedBeforeCursor = [{
    id: "inserted-earlier",
    workspace_id: "workspace-a",
    [column]: "2020-01-01",
  }];
  const deletedAhead = ["row-0000", "row-0001"];
  const scenario = createMock(original, {
    insertBeforePage: 2,
    insertedRows: insertedBeforeCursor,
    deleteBeforePage: 2,
    deleteIds: deletedAhead,
  });
  const result = await loadWorkspaceKeysetRows(scenario.client, tables[tableIndex], "workspace-a", {
    columns: "*",
    orderBy: column,
    pageSize: 1000,
  });
  assert.equal(result.error, null);
  const ids = result.data.map(row => row.id);
  assert.equal(new Set(ids).size, ids.length, tables[tableIndex] + " must not return duplicate rows");
  assert.deepEqual(new Set(ids), new Set(original.map(row => row.id)), tables[tableIndex] + " must preserve the rows fetched before concurrent mutations");
  assert.ok(!ids.includes("inserted-earlier"), "an insertion before the cursor is outside this traversal and must not shift later pages");
  assert.ok(scenario.requests.every(request => request.from === 0 && request.to === 999), "every page must use a cursor, never an offset");
  assert.ok(scenario.requests.every(request => request.workspaceId === "workspace-a"), "workspace scope must be retained on every page");
  assert.ok(scenario.requests.every(request => request.idOrder?.ascending === true), "ID tie-break must be explicit");
}

const nullRows = Array.from({ length: 1001 }, (_, index) => ({
  id: "null-" + String(index).padStart(4, "0"),
  workspace_id: "workspace-a",
  created_at: null,
}));
const nullScenario = createMock(nullRows, {
  insertBeforePage: 2,
  insertedRows: [{ id: "null-0000-new", workspace_id: "workspace-a", created_at: null }],
});
const nullResult = await loadWorkspaceKeysetRows(nullScenario.client, "condominium_funds", "workspace-a", { orderBy: "created_at" });
assert.equal(nullResult.data.length, nullRows.length);
assert.equal(new Set(nullResult.data.map(row => row.id)).size, nullRows.length);
assert.ok(nullScenario.requests[1].nullCursor === "created_at" && nullScenario.requests[1].idCursor, "NULL sort values must continue by ID");

const failing = createMock(Array.from({ length: 1001 }, (_, index) => ({
  id: "fail-" + String(index).padStart(4, "0"),
  workspace_id: "workspace-a",
  created_at: "2024-01-01",
})), { failPage: 2 });
await assert.rejects(loadWorkspaceKeysetRows(failing.client, "condominium_funds", "workspace-a"), /keyset page failure/);

const backend = await readFile("src/lib/bethagBackend.ts", "utf8");
const packageJson = JSON.parse(await readFile("package.json", "utf8"));
assert.match(backend, /loadWorkspaceKeysetRows/);
for (const [table, column] of tables.map((table, index) => [table, columns[index]])) {
  assert.ok(backend.includes('loadWorkspaceRows("' + table + '", "*", "' + column + '")') || (column === "created_at" && backend.includes('loadWorkspaceRows("' + table + '")')), "missing keyset loader call for " + table);
}
assert.ok(packageJson.scripts.test.includes("test-backend-state-accounting-keyset-pagination.mjs"));
console.log("Backend-state accounting keyset pagination concurrency regression: PASS");
