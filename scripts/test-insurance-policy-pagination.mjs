import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadInsurancePolicies } from "../src/lib/insurancePolicyPagination.mjs";
const source = await readFile(new URL("../src/InsurancePoliciesSection.tsx", import.meta.url), "utf8");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const loadStart = source.indexOf("const load = async");
const loadEnd = source.indexOf("\n  useEffect", loadStart);
assert.ok(loadStart >= 0 && loadEnd > loadStart);
const load = source.slice(loadStart, loadEnd);
assert.match(load, /loadInsurancePolicies\(supabase, workspaceId, condominium\.id\)/);
assert.doesNotMatch(load, /\.from\("condominium_insurance_policies"\)/);
assert.ok(packageJson.scripts.test.includes("test-insurance-policy-pagination.mjs"));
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
const first = Array.from({ length: 1000 }, (_, i) => ({ id: `policy-${i}`, end_date: "2027-01-01" }));
const second = [{ id: "policy-1000", end_date: "2027-01-02" }];
const { client, requests } = mockClient(new Map([[0, first], [1000, second]]));
const rows = await loadInsurancePolicies(client, "workspace-1", "condo-1");
assert.equal(rows.length, 1001);
assert.deepEqual(requests.map(({ from, to }) => [from, to]), [[0, 999], [1000, 1999]]);
assert.deepEqual(requests[0].filters, [["workspace_id", "workspace-1"], ["condominium_id", "condo-1"]]);
assert.deepEqual(requests[0].orders, [["end_date", { ascending: true }], ["id", { ascending: true }]]);
const failing = mockClient(new Map([[0, first]]), 1000);
await assert.rejects(loadInsurancePolicies(failing.client, "workspace-1", "condo-1"), /page failed/);
console.log("Insurance policy pagination regression checks passed.");
