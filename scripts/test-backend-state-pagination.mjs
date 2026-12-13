import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../src/lib/bethagBackend.ts", import.meta.url), "utf8");
assert.match(source, /\.range\(offset, offset \+ 999\)/, "workspace loader must page in 1,000-row chunks");
assert.match(source, /for \(let offset = 0; ; offset \+= 1000\)/, "workspace loader must continue through pages");
assert.match(source, /query\.order\("id", \{ ascending: true \}\)/, "paginated workspace tables need a deterministic id tie-breaker");
assert.match(source, /\.order\("created_at", \{ ascending: true \}\)\s*\.order\("id", \{ ascending: true \}\)\s*\.range\(offset, offset \+ 999\)/, "condominium members need deterministic pagination ordering");

const workspaceTables = [
  "condominium_units", "documents", "deadlines", "assemblies", "suppliers",
  "activities", "communications", "condominium_requests", "condominium_works",
  "condominium_fiscal_years", "condominium_ledger_entries", "condominium_funds",
  "condominium_expense_allocations", "condominium_tax_obligations",
  "condominium_legal_cases", "portal_access", "workspace_members",
  "condominium_member_transfers",
];
for (const table of workspaceTables) {
  assert.ok(source.includes(`loadWorkspaceRows("${table}"`) || source.includes(`loadWorkspaceRows(\n      "${table}"`), `${table} must use the paginated workspace loader`);
}
assert.ok(source.includes('loadWorkspaceRows("workspace_members", "*", "created_at", [["role", "collaborator"]])'),
  "collaborator role filter must be preserved while paging");
console.log("Backend state pagination regression checks passed.");
