import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { parseInvoiceAmount, parseInvoiceAmountStrict } from "../src/lib/invoiceAmount.mjs";

test("parses Italian and US grouped amounts, decimals and supported currency symbols", () => {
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

test("rejects malformed OCR, embedded currency markers and ambiguous excess decimals", () => {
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
});

test("preserves finite numeric inputs and rejects non-finite values", () => {
  assert.equal(parseInvoiceAmount(45.6), 45.6);
  assert.equal(parseInvoiceAmount(Infinity), 0);
  assert.equal(parseInvoiceAmount(NaN), 0);
});

test("strict parsing preserves Italian/US AI allocation amounts and distinguishes malformed OCR from zero", () => {
  assert.deepEqual(parseInvoiceAmountStrict("1.234,56"), { ok: true, value: 1234.56 });
  assert.deepEqual(parseInvoiceAmountStrict("€ 1.234,56"), { ok: true, value: 1234.56 });
  assert.deepEqual(parseInvoiceAmountStrict("1,234.56"), { ok: true, value: 1234.56 });
  assert.deepEqual(parseInvoiceAmountStrict("0,00"), { ok: true, value: 0 });
  assert.equal(parseInvoiceAmountStrict("1.23.4").ok, false);
  assert.equal(parseInvoiceAmountStrict("").ok, false);
  assert.equal(parseInvoiceAmountStrict(undefined).ok, false);

  const legacyItalianAmount = Number(String("1.234,56").replace(/[^0-9,.-]/g, "").replace(",", "."));
  assert.equal(Number.isNaN(legacyItalianAmount), true, "the previous AI intake parser turned a valid Italian grouped amount into NaN");
  assert.equal(Number.isFinite(legacyItalianAmount) ? legacyItalianAmount : 0, 0, "the previous fallback silently persisted the amount as zero");

  const main = await readFile(new URL("../src/main.tsx", import.meta.url), "utf8");
  assert.match(main, /import \{ parseInvoiceAmountStrict \} from "\.\/lib\/invoiceAmount\.mjs"/);
  const confirmStart = main.indexOf("const confirmDocumentAI = async");
  const invoiceBranch = main.indexOf('if (document.aiDocumentType === "Fattura" && extracted)', confirmStart);
  assert.ok(confirmStart >= 0 && invoiceBranch > confirmStart, "AI document confirmation boundaries");
  const allocationBranch = main.slice(confirmStart, invoiceBranch);
  assert.match(allocationBranch, /parseInvoiceAmountStrict/, "AI document allocation intake must use strict locale-aware amount parsing");
  assert.match(allocationBranch, /numericValidationErrors/, "malformed or missing extracted amounts must be visible as intake validation errors");
  assert.match(allocationBranch, /parseAiAllocationAmount\(rawAmount, true\)/, "truly absent per-unit amounts remain eligible for proportional calculation while malformed non-empty values fail closed");
  assert.match(allocationBranch, /expense_amount: expenseAmount/, "normalized total must be stored rather than silently converted to null/zero");

  const accounting = await readFile(new URL("../src/AccountingPage.tsx", import.meta.url), "utf8");
  const buildStart = accounting.indexOf("function buildAIAllocationProposal()");
  const buildEnd = accounting.indexOf("async function saveAllocationIntake()", buildStart);
  assert.ok(buildStart >= 0 && buildEnd > buildStart, "AI allocation proposal builder boundaries");
  const builder = accounting.slice(buildStart, buildEnd);
  assert.match(accounting, /import \{ parseInvoiceAmountStrict \} from "\.\/lib\/invoiceAmount\.mjs"/);
  assert.match(builder, /parseInvoiceAmountStrict/, "proposal builder must parse the original extracted locale values");
  assert.match(builder, /parsedExpenseAmount\.ok/, "proposal builder must fail closed on malformed extracted totals");

  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(packageJson.scripts.test.split("scripts/test-invoice-amount-validation.mjs").length - 1, 1,
    "the extended runtime regression must remain registered exactly once in npm test");
});
