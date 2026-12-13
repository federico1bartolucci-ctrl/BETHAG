import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadInvoiceSupplierRows, resolveInvoiceSupplierMatch } from "../src/lib/invoiceSupplierMatching.mjs";

const backendSource = await readFile(new URL("../src/lib/bethagBackend.ts", import.meta.url), "utf8");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const start = backendSource.indexOf("export async function confirmCondominiumInvoice");
const end = backendSource.indexOf("\nexport async function ", start + 1);
assert.ok(start >= 0 && end > start, "invoice confirmation function must exist");
const invoiceFunction = backendSource.slice(start, end);
assert.match(invoiceFunction, /loadInvoiceSupplierRows\(supabase, workspaceId, condominium\.id\)/);
assert.match(invoiceFunction, /resolveInvoiceSupplierMatch\(\{ supplierRows, supplierName, supplierVatNumber \}\)/);
assert.doesNotMatch(invoiceFunction, /\.from\("suppliers"\)\s*\.select\("id,name,data,condominium_id"\)[\s\S]{0,150}\.or\(/);
assert.ok(packageJson.scripts.test.includes("test-invoice-supplier-pagination.mjs"));

function mockClient(pages, errorOffset = null) {
  const requests = [];
  const client = {
    from(table) {
      const state = { table, columns: null, filters: [], scope: null, orders: [] };
      const query = {
        select(columns) { state.columns = columns; return query; },
        eq(column, value) { state.filters.push([column, value]); return query; },
        or(value) { state.scope = value; return query; },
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
const firstPage = Array.from({ length: 1000 }, (_, index) => ({
  id: `supplier-${index}`, name: `Vendor ${index}`, condominium_id: null, data: {},
}));
const secondPage = [
  { id: "supplier-late", name: "Azienda oltre limite", condominium_id: "condo-1", data: { vatNumber: "IT12345678901" } },
];
const { client, requests } = mockClient(new Map([[0, firstPage], [1000, secondPage]]));
const rows = await loadInvoiceSupplierRows(client, "workspace-1", "condo-1");
assert.equal(rows.length, 1001);
assert.deepEqual(requests.map(({ from, to }) => [from, to]), [[0, 999], [1000, 1999]]);
assert.deepEqual(requests[0].filters, [["workspace_id", "workspace-1"]]);
assert.equal(requests[0].scope, "condominium_id.eq.condo-1,condominium_id.is.null");
assert.deepEqual(requests[0].orders, [["id", { ascending: true }]]);
assert.equal(resolveInvoiceSupplierMatch({ supplierRows: rows, supplierName: "Azienda rilevata OCR", supplierVatNumber: "IT12345678901" }), "supplier-late");
await assert.rejects(loadInvoiceSupplierRows({ from(){ throw new Error("unexpected"); } }, "", "condo-1"), /obbligatori/);
const failing = mockClient(new Map([[0, firstPage]]), 1000);
await assert.rejects(loadInvoiceSupplierRows(failing.client, "workspace-1", "condo-1"), /page failed/);
console.log("Invoice supplier pagination regression checks passed.");
