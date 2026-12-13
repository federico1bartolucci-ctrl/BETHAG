import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadPaginatedWorkspaceRows } from "../src/lib/paginatedWorkspaceRows.ts";
const source = await readFile(new URL("../src/main.tsx", import.meta.url), "utf8");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const start = source.indexOf("const rawRows = Array.isArray(extracted.unitRows) ? extracted.unitRows : [];");
const end = source.indexOf("const parseAiAllocationAmount", start);
assert.ok(start >= 0 && end > start);
const block = source.slice(start, end);
assert.match(block, /loadPaginatedWorkspaceRows\(\s*supabase,\s*workspaceId,\s*"condominium_units",\s*"unit_code",\s*"id",\s*\[\["condominium_id", String\(condominium\.id\)\]\]/);
assert.doesNotMatch(block, /\.from\("condominium_units"\)/);
assert.ok(packageJson.scripts.test.includes("test-ai-riparto-unit-pagination.mjs"));
function mockClient(pages, errorOffset = null) {
  const requests = [];
  const client = {
    from(table) {
      const state = { table, columns: null, filters: [], orders: [] };
      const query = {
        select(columns) { state.columns = columns; return query; },
        eq(column, value) { state.filters.push([column, value]); return query; },
        order(column, options) { state.orders.push([column, options]); return query; },
        range(from, to) {
          requests.push({ ...state, filters: state.filters.slice(), orders: state.orders.slice(), from, to });
          if (from === errorOffset) return Promise.resolve({ data: null, error: new Error("page failed") });
          return Promise.resolve({ data: pages.get(from) ?? [], error: null });
        },
      };
      return query;
    },
  };
  return { client, requests };
}
const first = Array.from({ length: 1000 }, (_, i) => ({ id: `u-${i}`, unit_code: `U${i}`, data: {} }));
const second = [{ id: "u-1000", unit_code: "U1000", data: {} }];
const { client, requests } = mockClient(new Map([[0, first], [1000, second]]));
const rows = await loadPaginatedWorkspaceRows(client, "workspace-1", "condominium_units", "unit_code", "id", [["condominium_id", "condo-1"]]);
assert.equal(rows.length, 1001);
assert.deepEqual(requests.map(({ from, to }) => [from, to]), [[0, 999], [1000, 1999]]);
assert.deepEqual(requests[0].filters, [["workspace_id", "workspace-1"], ["condominium_id", "condo-1"]]);
assert.deepEqual(requests[0].orders, [["unit_code", { ascending: true }], ["id", { ascending: true }]]);
const failing = mockClient(new Map([[0, first]]), 1000);
await assert.rejects(loadPaginatedWorkspaceRows(failing.client, "workspace-1", "condominium_units", "unit_code", "id", [["condominium_id", "condo-1"]]), /page failed/);
console.log("AI riparto unit pagination regression checks passed.");
