import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../src/AccountingPage.tsx", import.meta.url), "utf8");
const helperStart = source.indexOf("const loadAllPages = async");
const helperEnd = source.indexOf("const resolvedDbCondominiumId", helperStart);
assert.ok(helperStart >= 0 && helperEnd > helperStart, "accounting page loader helper exists");
const helper = source.slice(helperStart, helperEnd);
assert.ok(helper.includes("queryFactory().range(offset, offset + 999)"));
assert.ok(helper.includes("for (let offset = 0; ; offset += 1000)"));
assert.ok(helper.includes("if (error) return { data: null, error }"));
assert.ok(helper.includes("if (!Array.isArray(data))"));
assert.ok(helper.includes("if (data.length < 1000)"));

const tables = [
  "condominium_fiscal_years", "condominium_ledger_entries", "condominium_funds",
  "condominium_tax_obligations", "condominium_legal_cases", "condominium_expense_allocations",
  "condominium_allocation_intakes", "condominium_units", "condominium_millesimal_tables",
  "condominium_millesimal_values", "condominium_consumption_readings",
  "condominium_allocation_rules", "condominium_installments", "condominium_budgets",
  "condominium_fiscal_carryovers", "condominium_accounting_settings",
  "condominium_fiscal_carryover_compensations",
];
for (const table of tables) {
  assert.ok(source.includes(`loadAllPages(() => supabase.from("${table}")`),
    `${table} must use paginated loading`);
}
assert.ok(source.includes("loadAccountingCondominiumMembers(supabase, workspaceId)"),
  "member loading must retain its existing workspace-scoped paginated helper");
assert.ok(source.includes('.order("id", { ascending: true })'),
  "paginated queries must use a stable id tie-breaker");
assert.ok(source.includes("allocationIntakesResult"),
  "allocation intake query errors remain in shared error handling");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.ok(packageJson.scripts.test.includes("test-accounting-pagination.mjs"));
console.log("Accounting pagination regression checks passed.");
