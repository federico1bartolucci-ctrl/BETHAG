import assert from "node:assert/strict";
import { resolveInvoiceSupplierMatch } from "../src/lib/invoiceSupplierMatching.mjs";

const supplier = (id, name, vatNumber = "") => ({ id, name, data: { vatNumber } });

assert.throws(
  () => resolveInvoiceSupplierMatch({
    supplierRows: [supplier("a", "Alpha Srl", "IT123"), supplier("b", "Beta Srl", "IT123")],
    supplierName: "Alpha Srl",
    supplierVatNumber: "IT123",
  }),
  /più fornitori/,
  "duplicate VAT matches require manual selection",
);
assert.equal(
  resolveInvoiceSupplierMatch({
    supplierRows: [supplier("a", "Alpha Srl", "IT123"), supplier("b", "Beta Srl", "IT456")],
    supplierName: "Alpha Srl",
    supplierVatNumber: "IT123",
  }),
  "a",
  "a unique VAT match is selected",
);
assert.throws(
  () => resolveInvoiceSupplierMatch({
    supplierRows: [supplier("a", "Studio Alfa"), supplier("b", "Studio Alfa Tecnica")],
    supplierName: "Alfa",
    supplierVatNumber: "",
  }),
  /più anagrafiche/,
  "ambiguous partial-name matches require manual selection",
);
assert.equal(
  resolveInvoiceSupplierMatch({
    supplierRows: [supplier("a", "Studio Alfa"), supplier("b", "Studio Alfa Tecnica")],
    supplierName: "Studio Alfa",
    supplierVatNumber: "",
  }),
  "a",
  "an exact name match remains deterministic",
);
assert.throws(
  () => resolveInvoiceSupplierMatch({
    supplierRows: [supplier("a", "Alpha Srl", "IT999")],
    supplierName: "Alpha Srl",
    supplierVatNumber: "IT123",
  }),
  /non coincide/,
  "an exact-name match with conflicting VAT is rejected",
);
assert.equal(
  resolveInvoiceSupplierMatch({
    supplierRows: [supplier("a", "3M Italia"), supplier("b", "6M Italia")],
    supplierName: "3M Italia",
    supplierVatNumber: "",
  }),
  "a",
  "digit-bearing supplier names remain distinct after Unicode normalization",
);
assert.equal(
  resolveInvoiceSupplierMatch({
    supplierRows: [supplier("a", "Alpha Srl")],
    supplierName: "Unknown Supplier",
    supplierVatNumber: "",
  }),
  null,
  "no match remains unresolved",
);

console.log("Supplier ambiguity runtime regression passed.");
