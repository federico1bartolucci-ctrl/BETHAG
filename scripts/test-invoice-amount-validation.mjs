import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { parseInvoiceAmount, parseInvoiceAmountStrict } from "../src/lib/invoiceAmount.mjs";
import { parseBethagAmount, parseBethagAmountStrict } from "../src/lib/parseBethagAmount.mjs";

test("parses Italian and US grouped currency amounts and supported symbols", () => {
  assert.equal(parseInvoiceAmount("€ 1.234,56"), 1234.56);
  assert.equal(parseInvoiceAmount("1.234,56 €"), 1234.56);
  assert.equal(parseInvoiceAmount("EUR 1.234,56"), 1234.56);
  assert.equal(parseInvoiceAmount("1.234,56 EUR"), 1234.56);
  assert.equal(parseInvoiceAmount("$1,234.56"), 1234.56);
  assert.equal(parseInvoiceAmount("1,234.56"), 1234.56);
  assert.equal(parseInvoiceAmount("1234,5"), 1234.5);
  assert.equal(parseInvoiceAmount("1234.50"), 1234.5);
  assert.equal(parseInvoiceAmount("1234"), 1234);
  assert.equal(parseInvoiceAmount("0,01"), 0.01);
});

test("shared BETHAG parser handles grouping, spaces, currency, negatives and OCR fallbacks", () => {
  const cases = [
    ["€ 1.234,56", 1234.56],
    ["1.234,56", 1234.56],
    ["1,234.56", 1234.56],
    ["1.234", 1234],
    ["1,234", 1.234],
    ["1.234.567,89", 1234567.89],
    ["1,234,567", 1234567],
    ["1 234,56", 1234.56],
    ["−1.234,56", -1234.56],
    ["(1.234,56)", -1234.56],
    [".5", 0.5],
    ["0,001", 0.001],
  ];
  for (const [input, expected] of cases) assert.equal(parseBethagAmount(input), expected, String(input));
  assert.deepEqual(parseBethagAmountStrict("1.234,56"), { ok: true, value: 1234.56 });
  assert.equal(Number.isNaN(parseBethagAmount("malformed", Number.NaN)), true);
  assert.equal(Number.isNaN(parseBethagAmount("12 34", Number.NaN)), true);
  assert.equal(Number.isNaN(parseBethagAmount("1€2", Number.NaN)), true);
});

test("rejects malformed OCR and sub-cent values in currency fields", () => {
  for (const value of [
    "abc 123",
    "12abc34",
    "1.23.4",
    "1,2,3",
    "12,3456",
    "1€2",
    "12 34",
    "0,001",
    "0.001",
    "",
    undefined,
  ]) assert.equal(parseInvoiceAmount(value), 0, String(value));
  assert.equal(parseInvoiceAmountStrict("0,001").ok, false);
  assert.equal(parseInvoiceAmountStrict("1.234,56").ok, true);
});

test("preserves finite numeric inputs and rejects non-finite values", () => {
  assert.equal(parseInvoiceAmount(45.6), 45.6);
  assert.equal(parseInvoiceAmount(Infinity), 0);
  assert.equal(parseInvoiceAmount(NaN), 0);
});

test("AI allocation intake and Accounting builder use shared locale parsing without silent zeroing", async () => {
  const legacyItalianAmount = Number(String("1.234,56").replace(/[^0-9,.-]/g, "").replace(",", "."));
  assert.equal(Number.isNaN(legacyItalianAmount), true, "the previous AI intake parser turned a valid Italian grouped amount into NaN");
  assert.equal(Number.isFinite(legacyItalianAmount) ? legacyItalianAmount : 0, 0, "the previous fallback silently persisted the amount as zero");

  const main = await readFile(new URL("../src/main.tsx", import.meta.url), "utf8");
  assert.match(main, /import \{ parseInvoiceAmountStrict \} from "\.\/lib\/invoiceAmount\.mjs"/);
  assert.match(main, /import \{ parseBethagAmount \} from "\.\/lib\/parseBethagAmount\.mjs"/);
  const confirmStart = main.indexOf("const confirmDocumentAI = async");
  const invoiceBranchStart = main.indexOf('if (document.aiDocumentType === "Fattura" && extracted)', confirmStart);
  assert.ok(confirmStart >= 0 && invoiceBranchStart > confirmStart, "AI document confirmation boundaries");
  const allocationBranch = main.slice(confirmStart, invoiceBranchStart);
  assert.match(allocationBranch, /parseInvoiceAmountStrict/, "AI allocation money must use strict currency parsing");
  assert.match(allocationBranch, /parseBethagAmount\(rawMillesimi, Number\.NaN\)/, "AI allocation millesimi must use locale-aware number parsing");
  assert.match(allocationBranch, /numericValidationErrors/, "malformed non-empty row amounts/millesimi and invalid totals must be visible for review");
  assert.match(allocationBranch, /alcune righe contengono dati non riconosciuti/, "the intake status message must not misreport numeric errors as unit matching errors");
  assert.match(allocationBranch, /expense_amount: expenseAmount/, "normalized total must be stored rather than silently converted to null/zero");
  const invoiceStart = main.indexOf('if (document.aiDocumentType === "Fattura" && extracted)');
  const invoiceEnd = main.indexOf('setDocuments((current) => current.map((doc) => doc.id === id ? { ...doc, aiStatus: "Confermato" } : doc));', invoiceStart);
  assert.ok(invoiceStart >= 0 && invoiceEnd > invoiceStart, "AI invoice confirmation boundaries");
  const invoiceBranch = main.slice(invoiceStart, invoiceEnd);
  assert.match(invoiceBranch, /const parseAmount = \(value: any\) => \{\s*const parsed = parseInvoiceAmountStrict\(value\);\s*return parsed\.ok \? parsed\.value : Number\.NaN;\s*\}/,
    "AI invoice confirmation must use the shared strict locale-aware currency parser");
  assert.doesNotMatch(invoiceBranch, /replace\(\/\[\^0-9,.-\]\/g/,
    "AI invoice confirmation must not use the old single-separator replacement");


  const accounting = await readFile(new URL("../src/AccountingPage.tsx", import.meta.url), "utf8");
  assert.match(accounting, /import \{ parseInvoiceAmountStrict \} from "\.\/lib\/invoiceAmount\.mjs"/);
  assert.match(accounting, /import \{ parseBethagAmount \} from "\.\/lib\/parseBethagAmount\.mjs"/);
  const buildStart = accounting.indexOf("function buildAIAllocationProposal()");
  const buildEnd = accounting.indexOf("async function saveAllocationIntake()", buildStart);
  assert.ok(buildStart >= 0 && buildEnd > buildStart, "AI allocation proposal builder boundaries");
  const builder = accounting.slice(buildStart, buildEnd);
  assert.match(builder, /parseOptionalAllocationMillesimi/, "proposal builder must use a separate locale-aware millesimi parser");
  assert.match(builder, /parseInvoiceAmountStrict/, "proposal builder must parse original monetary values strictly");
  assert.match(builder, /parsedExpenseAmount\.ok/, "proposal builder must fail closed on malformed extracted totals");
  assert.match(builder, /extractedExpenseAmount = \[extracted\?\.expense_amount, extracted\?\.expenseAmount, extracted\?\.amount, extracted\?\.totalAmount\]/, "Accounting must recognize all supported extracted total amount aliases");
  assert.match(builder, /sourceRows\.some\(/, "proposal builder must reject malformed rows before proportional calculation");
  assert.match(builder, /parseBethagAmount\(rawExtractedTotalMillesimi, Number\.NaN\)/, "grouped extracted total millesimi must use the shared locale parser");

  const backend = await readFile(new URL("../src/lib/bethagBackend.ts", import.meta.url), "utf8");
  assert.match(backend, /import \{ parseBethagAmount as parseSharedBethagAmount \} from "\.\/parseBethagAmount\.mjs"/);
  assert.match(backend, /return parseSharedBethagAmount\(value, 0\)/, "backend keeps its zero fallback without a second parser");

  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(packageJson.scripts.test.split("scripts/test-invoice-amount-validation.mjs").length - 1, 1,
    "the extended runtime regression must remain registered exactly once in npm test");
});
