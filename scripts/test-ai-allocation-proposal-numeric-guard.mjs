import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { validateAiAllocationProposalRows } from "../src/lib/aiAllocationProposalValidation.mjs";

const validRows = [
  { unit_id: "unit-a", millesimi: 600, amount: 60 },
  { unit_id: "unit-b", millesimi: 400, amount: 40 },
];

assert.deepEqual(
  validateAiAllocationProposalRows({ expenseAmount: 100, rows: validRows }),
  { ok: true, total: 100, totalMillesimi: 1000 },
);

const invalidCases = [
  ["empty expense", { expenseAmount: "", rows: validRows }, "invalid_expense_amount"],
  ["zero expense", { expenseAmount: 0, rows: validRows }, "invalid_expense_amount"],
  ["non-finite expense", { expenseAmount: Number.NaN, rows: validRows }, "invalid_expense_amount"],
  ["sub-cent expense", { expenseAmount: 100.001, rows: validRows }, "invalid_expense_amount"],
  ["empty rows", { expenseAmount: 100, rows: [] }, "empty_rows"],
  ["missing unit", { expenseAmount: 100, rows: [{ unit_id: "", millesimi: 1000, amount: 100 }] }, "invalid_unit_id"],
  ["blank millesimi", { expenseAmount: 100, rows: [{ unit_id: "unit-a", millesimi: "", amount: 100 }] }, "missing_row_numeric_value"],
  ["whitespace millesimi", { expenseAmount: 100, rows: [{ unit_id: "unit-a", millesimi: "   ", amount: 100 }] }, "missing_row_numeric_value"],
  ["blank row amount", { expenseAmount: 100, rows: [{ unit_id: "unit-a", millesimi: 1000, amount: "" }] }, "missing_row_numeric_value"],
  ["whitespace row amount", { expenseAmount: 100, rows: [{ unit_id: "unit-a", millesimi: 1000, amount: "  " }] }, "missing_row_numeric_value"],
  ["null row amount", { expenseAmount: 100, rows: [{ unit_id: "unit-a", millesimi: 1000, amount: null }] }, "missing_row_numeric_value"],
  ["boolean millesimi", { expenseAmount: 100, rows: [{ unit_id: "unit-a", millesimi: true, amount: 100 }] }, "invalid_row_numeric_type"],
  ["boolean row amount", { expenseAmount: 100, rows: [{ unit_id: "unit-a", millesimi: 1000, amount: true }] }, "invalid_row_numeric_type"],
  ["array row amount", { expenseAmount: 100, rows: [{ unit_id: "unit-a", millesimi: 1000, amount: [] }] }, "invalid_row_numeric_type"],
  ["negative millesimi", { expenseAmount: 100, rows: [{ unit_id: "unit-a", millesimi: -1, amount: 100 }] }, "invalid_millesimi"],
  ["non-finite millesimi", { expenseAmount: 100, rows: [{ unit_id: "unit-a", millesimi: Number.NaN, amount: 100 }] }, "invalid_millesimi"],
  ["negative row amount", { expenseAmount: 100, rows: [{ unit_id: "unit-a", millesimi: 1000, amount: -1 }] }, "invalid_row_amount"],
  ["non-finite row amount", { expenseAmount: 100, rows: [{ unit_id: "unit-a", millesimi: 1000, amount: Number.NaN }] }, "invalid_row_amount"],
  ["sub-cent row amount", { expenseAmount: 100, rows: [{ unit_id: "unit-a", millesimi: 1000, amount: 99.999 }] }, "invalid_row_amount"],
  ["zero millesimi total", { expenseAmount: 100, rows: [{ unit_id: "unit-a", millesimi: 0, amount: 100 }] }, "invalid_total_millesimi"],
  ["unbalanced rows", { expenseAmount: 100, rows: [{ unit_id: "unit-a", millesimi: 1000, amount: 99 }] }, "row_total_mismatch"],
];

for (const [name, input, expectedCode] of invalidCases) {
  const result = validateAiAllocationProposalRows(input);
  assert.equal(result.ok, false, name);
  assert.equal(result.code, expectedCode, name);
}

const accounting = await readFile(new URL("../src/AccountingPage.tsx", import.meta.url), "utf8");
const buildStart = accounting.indexOf("function buildAIAllocationProposal()");
const buildEnd = accounting.indexOf("async function saveAllocationIntake()", buildStart);
assert.ok(buildStart >= 0 && buildEnd > buildStart, "AI proposal builder must exist");
const buildHandler = accounting.slice(buildStart, buildEnd);
assert.ok(buildHandler.includes("validateAiAllocationProposalRows"), "AI proposal builder must call the runtime validator");
assert.ok(buildHandler.includes("extractedExpenseAmount"), "blank extracted amounts must fall back to the selected ledger amount");
assert.ok(buildHandler.includes("sourceRows.some"), "malformed extracted row numbers must be rejected before normalization");
assert.ok(buildHandler.includes("sourceRows.length !== extractedRows.length"), "AI rows that cannot be mapped into the selected condominium/table scope must fail closed instead of being silently discarded");

const saveStart = accounting.indexOf("async function saveAllocationIntake()");
const saveEnd = accounting.indexOf("async function confirmAllocationIntake", saveStart);
assert.ok(saveStart >= 0 && saveEnd > saveStart, "allocation-intake save handler must exist");
assert.ok(
  accounting.slice(saveStart, saveEnd).includes('allocationIntakeForm.source === "AI"') &&
    accounting.slice(saveStart, saveEnd).includes("validateAiAllocationProposalRows"),
  "AI proposals must be revalidated immediately before persistence",
);

const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.equal(
  packageJson.scripts.test.split("test-ai-allocation-proposal-numeric-guard.mjs").length - 1,
  1,
  "AI allocation proposal numeric regression must be registered exactly once in npm test",
);

console.log("AI allocation proposal numeric validation runtime regression passed.");
