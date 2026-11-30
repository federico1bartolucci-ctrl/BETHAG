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
  "a single exact name takes precedence over partial candidates",
);
assert.throws(
  () => resolveInvoiceSupplierMatch({
    supplierRows: [supplier("a", "Acme Srl"), supplier("b", "Ácme Srl")],
    supplierName: "ACME SRL",
    supplierVatNumber: "",
  }),
  /più anagrafiche esatte/,
  "duplicate exact normalized names must require manual selection instead of choosing the first row",
);
assert.throws(
  () => resolveInvoiceSupplierMatch({
    supplierRows: [supplier("a", "Acme Srl"), supplier("b", "Ácme Srl", "IT999")],
    supplierName: "Acme Srl",
    supplierVatNumber: "IT123",
  }),
  /più anagrafiche esatte/,
  "multiple exact names with no matching VAT must not silently select a row",
);
assert.equal(
  resolveInvoiceSupplierMatch({
    supplierRows: [supplier("a", "Acme Srl", "IT123"), supplier("b", "Ácme Srl", "IT999")],
    supplierName: "Acme Srl",
    supplierVatNumber: "IT123",
  }),
  "a",
  "a unique VAT match can disambiguate duplicate normalized names",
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
