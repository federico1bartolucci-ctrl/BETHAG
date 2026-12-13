import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { normalizeInvoiceMatchText } from "../src/lib/invoiceMatchNormalization.mjs";

assert.equal(normalizeInvoiceMatchText("Città Centro"), "citta centro");
assert.equal(normalizeInvoiceMatchText("  FORNITORE   À "), "fornitore a");
assert.equal(normalizeInvoiceMatchText("3M"), "3m");
assert.equal(normalizeInvoiceMatchText("6M"), "6m");
assert.notEqual(
  normalizeInvoiceMatchText("3M"),
  normalizeInvoiceMatchText("6M"),
  "supplier brands distinguished only by digits must never collapse to the same normalized name",
);
assert.equal(normalizeInvoiceMatchText("A2A"), "a2a");
assert.equal(normalizeInvoiceMatchText("A6A"), "a6a");
assert.notEqual(normalizeInvoiceMatchText("A2A"), normalizeInvoiceMatchText("A6A"));
assert.equal(normalizeInvoiceMatchText("Lavoro 2026 - Lotto 3"), "lavoro 2026 lotto 3");

const backend = await readFile("src/lib/bethagBackend.ts", "utf8");
const invoiceStart = backend.indexOf("export async function confirmCondominiumInvoice(");
const invoiceEnd = backend.indexOf("\nexport async function ", invoiceStart + 1);
assert.ok(invoiceStart >= 0 && invoiceEnd > invoiceStart, "invoice confirmation function must exist");
const invoiceBlock = backend.slice(invoiceStart, invoiceEnd);
assert.match(backend, /import \{ normalizeInvoiceMatchText \} from "\.\/invoiceMatchNormalization\.mjs";/);
assert.match(backend, /import \{[^}]*resolveInvoiceSupplierMatch[^}]*\} from "\.\/invoiceSupplierMatching\.mjs";/);
assert.match(invoiceBlock, /resolveInvoiceSupplierMatch\(\{ supplierRows, supplierName, supplierVatNumber \}\)/);
assert.match(invoiceBlock, /const normalizeWorkReference = \(value: unknown\) => normalizeInvoiceMatchText\(value\);/);
assert.ok(
  !invoiceBlock.includes(String.raw`replace(/[\\u0300-\\u036f]/g`),
  "invoice matching must not retain the over-escaped Unicode character class",
);

const packageJson = JSON.parse(await readFile("package.json", "utf8"));
assert.equal(
  packageJson.scripts.test.split("test-invoice-match-normalization.mjs").length - 1,
  1,
  "the runtime normalization regression must be registered exactly once in npm test",
);

console.log("PASS invoice supplier/work-reference normalization preserves significant digits and removes Unicode combining marks.");
