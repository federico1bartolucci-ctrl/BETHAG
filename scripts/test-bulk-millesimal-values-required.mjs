import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { validateMillesimalValue } from "../src/lib/millesimalValueValidation.mjs";

assert.deepEqual(validateMillesimalValue(""), { ok: false, code: "missing_millesimal_value" });
assert.deepEqual(validateMillesimalValue("   "), { ok: false, code: "missing_millesimal_value" });
assert.deepEqual(validateMillesimalValue(null), { ok: false, code: "invalid_millesimal_value" });
assert.deepEqual(validateMillesimalValue("not-a-number"), { ok: false, code: "invalid_millesimal_value" });
assert.deepEqual(validateMillesimalValue("-0.001"), { ok: false, code: "invalid_millesimal_value" });
assert.deepEqual(validateMillesimalValue("0"), { ok: true, value: 0 });
assert.deepEqual(validateMillesimalValue("125.500"), { ok: true, value: 125.5 });

const source = await readFile(new URL("../src/AccountingPage.tsx", import.meta.url), "utf8");
const start = source.indexOf("async function saveBulkMillesimalValues()");
const end = source.indexOf("async function saveMillesimalValue(", start);
assert.notEqual(start, -1, "bulk millesimal save handler must exist");
assert.notEqual(end, -1, "bulk save handler must have a bounded source section");
const handler = source.slice(start, end);
assert.ok(handler.includes('validateMillesimalValue(bulkMillesimalValues[unit.id] ?? "")'),
  "bulk save must validate the raw value and reject missing entries");
assert.ok(handler.includes("validatedValues.get(unit.id)"),
  "bulk save must persist only validated numeric values");
assert.ok(source.includes('?.value??0) ? "" : String(') || source.includes('?.value == null ? "" : String('),
  "units without an existing saved value must start blank rather than silently defaulting to zero");
assert.ok(source.includes('value={bulkMillesimalValues[u.id]??""}'),
  "unassigned bulk inputs must remain visibly blank until the user enters a value");
assert.ok(source.includes("[u.id]:e.target.value"),
  "bulk input must preserve an empty raw value instead of coercing it to zero");
assert.ok(source.includes('initial[u.id]=existing ? String(existing.value) : ""'),
  "opening the bulk form must leave units without saved quotas blank");
assert.equal((source.match(/onConflict:"workspace_id,table_id,unit_id"/g) ?? []).length, 2,
  "both bulk and single-value upserts must target the workspace-scoped unique index");
assert.ok(!source.includes('onConflict:"table_id,unit_id"'),
  "the stale conflict target must not remain");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.equal(packageJson.scripts.test.split("test-bulk-millesimal-values-required.mjs").length - 1, 1,
  "bulk millesimal regression must run exactly once in npm test");
console.log("Bulk millesimal required-value runtime regression passed.");
