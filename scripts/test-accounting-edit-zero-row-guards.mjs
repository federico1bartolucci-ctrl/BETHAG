import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { requireAccountingUpdatedRow } from "../src/lib/accountingUpdateResult.mjs";

function makeQuery(result) {
  const calls = { selected: null, maybeSingle: 0 };
  return {
    calls,
    select(columns) { calls.selected = columns; return this; },
    async maybeSingle() { calls.maybeSingle++; return result; },
  };
}

const ok = makeQuery({ data: { id: "row-1" }, error: null });
assert.deepEqual(await requireAccountingUpdatedRow(ok, "Il fondo"), { id: "row-1" });
assert.deepEqual(ok.calls, { selected: "id", maybeSingle: 1 });
const zero = makeQuery({ data: null, error: null });
await assert.rejects(() => requireAccountingUpdatedRow(zero, "Il fondo"), /nessuna modifica confermata/);
const malformed = makeQuery({ data: {}, error: null });
await assert.rejects(() => requireAccountingUpdatedRow(malformed, "La pratica legale"), /nessuna modifica confermata/);
const dbError = new Error("RLS/network failure");
await assert.rejects(() => requireAccountingUpdatedRow(makeQuery({ data: null, error: dbError }), "La ripartizione"), e => e === dbError);

const source = await readFile(new URL("../src/AccountingPage.tsx", import.meta.url), "utf8");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const cases = [
  { name: "saveFund", start: "async function saveFund(", end: "async function saveTax(", table: "condominium_funds", id: "editingFund.id", close: "setShowFundForm(false)", idempotentCreate: true },
  { name: "saveTax", start: "async function saveTax(", end: "async function saveCase(", table: "condominium_tax_obligations", id: "editingTax.id", close: "setShowTaxForm(false)", idempotentCreate: true },
  { name: "saveCase", start: "async function saveCase(", end: "function calculateAutomaticPreview(", table: "condominium_legal_cases", id: "editingCase.id", close: "setShowCaseForm(false)", idempotentCreate: true },
  { name: "saveAllocation", start: "async function saveAllocation(", end: "function openManualAllocationIntake(", table: "condominium_expense_allocations", id: "editingAllocation.id", close: "setShowAllocationForm(false)" },
  { name: "saveAllocationIntake", start: "async function saveAllocationIntake(", end: "async function confirmAllocationIntake(", table: "condominium_allocation_intakes", id: "editingAllocationIntakeId", close: "setShowAllocationIntakeForm(false)" },
];

for (const item of cases) {
  const start = source.indexOf(item.start);
  const end = source.indexOf(item.end, start);
  assert.ok(start >= 0 && end > start, item.name + " boundaries");
  const body = source.slice(start, end);
  assert.ok(body.includes('from("' + item.table + '")'), item.name + " table scope");
  assert.ok(body.includes(".update(payload)"), item.name + " update path");
  assert.ok(body.includes('.eq("id", ' + item.id + ")"), item.name + " ID scope");
  assert.ok(body.includes('.eq("workspace_id", workspaceId)'), item.name + " workspace scope");
  assert.ok(body.includes('.eq("condominium_id", dbCondominiumId)'), item.name + " condominium scope");
  assert.ok(body.includes("requireAccountingUpdatedRow("), item.name + " zero-row guard");
  if (item.idempotentCreate) {
    assert.ok(body.includes("insertAccountingAuxiliaryRecord("), item.name + " idempotent create path");
    assert.ok(!body.includes('.from("' + item.table + '").insert(payload)'), item.name + " must not retain an unguarded insert");
  } else {
    assert.ok(body.includes('.from("' + item.table + '").insert(payload)'), item.name + " existing create path");
  }
  assert.ok(body.indexOf("requireAccountingUpdatedRow(") < body.indexOf(item.close), item.name + " close after confirmed update");
}
assert.match(packageJson.scripts.test, /test-accounting-edit-zero-row-guards\.mjs/);
console.log("Accounting edit zero-row and condominium-scope runtime regression: PASS");
