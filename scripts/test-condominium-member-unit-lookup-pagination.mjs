import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadCondominiumUnitsForLookup } from "../src/lib/condominiumUnitLookupPagination.ts";

const source = await readFile(new URL("../src/lib/bethagBackend.ts", import.meta.url), "utf8");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const memberStart = source.indexOf("export async function saveCondominiumMember(");
const memberEnd = source.indexOf("\nexport async function ", memberStart + 1);
const member = source.slice(memberStart, memberEnd);
assert.match(member, /loadCondominiumUnitsForLookup\(supabase, condominium\.id, "id, unit_code, data", workspaceId\)/);
assert.doesNotMatch(member, /\.from\("condominium_units"\)\s*\.select\("id, unit_code, data"\)/);

const unitStart = source.indexOf("export async function saveCondominiumUnit(");
const unitEnd = source.indexOf("\nexport async function ", unitStart + 1);
const unit = source.slice(unitStart, unitEnd);
assert.match(unit, /loadCondominiumUnitsForLookup\(supabase, condominium\.id, undefined, workspaceId\)/);
assert.doesNotMatch(unit, /\.from\("condominium_units"\)\s*\.select\("id, unit_code, building_code, lifecycle_status"\)/);

const syncStart = source.indexOf("async function syncBackendStateNow(");
const syncEnd = source.indexOf("\nexport async function ", syncStart + 1);
const sync = source.slice(syncStart, syncEnd);
assert.equal((sync.match(/loadCondominiumUnitsForLookup\(supabase, unitCondominiums, "id, condominium_id, unit_code", workspaceId\)/g) ?? []).length, 2);
assert.doesNotMatch(sync, /\.from\("condominium_units"\)\s*\.select\("id, condominium_id, unit_code"\)/);

const deleteStart = source.indexOf("export async function deleteCondominiumMember(");
const deleteEnd = source.indexOf("\nexport async function ", deleteStart + 1);
assert.doesNotMatch(source.slice(deleteStart, deleteEnd), /\.from\("condominium_units"\)/, "owner refs are cleaned by the database trigger");

const supplierStart = source.indexOf("const condominiumSupplierLegacyByDbId");
const supplierEnd = source.indexOf("const mappedCondominiumUnits", supplierStart);
assert.ok(supplierStart >= 0 && supplierEnd > supplierStart);
const supplierBlock = source.slice(supplierStart, supplierEnd);
assert.match(supplierBlock, /for \(let offset = 0; ; offset \+= 1000\)/);
assert.match(supplierBlock, /\.order\("id", \{ ascending: true \}\)/);
assert.match(supplierBlock, /\.range\(offset, offset \+ 999\)/);
assert.match(supplierBlock, /if \(data\.length < 1000\) break/);
assert.ok(packageJson.scripts.test.includes("test-condominium-member-unit-lookup-pagination.mjs"));
function mockClient(pages, errorOffset = null) {
  const requests = [];
  const client = {
    from(table) {
      const state = { table, columns: null, filters: [], orders: [] };
      const query = {
        select(columns) { state.columns = columns; return query; },
        eq(column, value) { state.filters.push(["eq", column, value]); return query; },
        in(column, value) { state.filters.push(["in", column, value]); return query; },
        order(column, options) { state.orders.push([column, options]); return query; },
        range(from, to) {
          requests.push({ ...state, filters: state.filters.slice(), orders: state.orders.slice(), from, to });
          if (from === errorOffset) return Promise.resolve({ data: null, error: new Error("later page failed") });
          return Promise.resolve({ data: pages.get(from) ?? [], error: null });
        },
      };
      return query;
    },
  };
  return { client, requests };
}
const firstPage = Array.from({ length: 1000 }, (_, index) => ({ id: `unit-${index}`, unit_code: `Unit ${index}`, data: {} }));
const secondPage = [{ id: "unit-1000", unit_code: "Unit 1000", data: { millesimi: 75 } }];
const { client, requests } = mockClient(new Map([[0, firstPage], [1000, secondPage]]));
const rows = await loadCondominiumUnitsForLookup(client, "condominium-1", "id, unit_code, data", "workspace-1");
assert.equal(rows.length, 1001);
assert.deepEqual(requests.map(({ from, to }) => [from, to]), [[0, 999], [1000, 1999]]);
assert.deepEqual(requests[0].filters, [["eq", "condominium_id", "condominium-1"], ["eq", "workspace_id", "workspace-1"]]);
assert.deepEqual(requests[0].orders, [["id", { ascending: true }]]);
const syncLookup = mockClient(new Map([[0, firstPage], [1000, secondPage]]));
const condoIds = ["condo-1", "condo-2"];
const syncRows = await loadCondominiumUnitsForLookup(syncLookup.client, condoIds, "id, condominium_id, unit_code", "workspace-1");
assert.equal(syncRows.length, 1001);
assert.deepEqual(syncLookup.requests[0].filters, [["in", "condominium_id", condoIds], ["eq", "workspace_id", "workspace-1"]]);
const failing = mockClient(new Map([[0, firstPage]]), 1000);
await assert.rejects(loadCondominiumUnitsForLookup(failing.client, "condominium-1", undefined, "workspace-1"), /later page failed/);
const empty = mockClient(new Map());
assert.deepEqual(await loadCondominiumUnitsForLookup(empty.client, "", undefined, "workspace-1"), []);
assert.equal(empty.requests.length, 0);
console.log("Condominium unit lookup pagination regression checks passed.");
