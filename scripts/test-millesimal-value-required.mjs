import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { validateMillesimalValue } from "../src/lib/millesimalValueValidation.mjs";

assert.deepEqual(validateMillesimalValue(""), { ok: false, code: "missing_millesimal_value" });
assert.deepEqual(validateMillesimalValue("   "), { ok: false, code: "missing_millesimal_value" });
assert.deepEqual(validateMillesimalValue(null), { ok: false, code: "invalid_millesimal_value" });
assert.deepEqual(validateMillesimalValue("not-a-number"), { ok: false, code: "invalid_millesimal_value" });
assert.deepEqual(validateMillesimalValue("-0.001"), { ok: false, code: "invalid_millesimal_value" });
assert.deepEqual(validateMillesimalValue(0), { ok: true, value: 0 });
assert.deepEqual(validateMillesimalValue("0"), { ok: true, value: 0 });
assert.deepEqual(validateMillesimalValue("125.500"), { ok: true, value: 125.5 });

const accounting = await readFile(new URL("../src/AccountingPage.tsx", import.meta.url), "utf8");
assert.ok(accounting.includes("validateMillesimalValue(millesimalValueForm.value)"), "single millesimal save must validate the raw input before numeric conversion");
assert.ok(accounting.includes('value:"",excluded:false'), "new millesimal value form must represent an untouched field as empty");
assert.ok(accounting.includes("value:e.target.value"), "millesimal input must preserve the raw empty string instead of coercing it to zero");

const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.equal(
  packageJson.scripts.test.split("test-millesimal-value-required.mjs").length - 1,
  1,
  "millesimal empty-value regression must be registered exactly once in npm test",
);
console.log("Millesimal value required-input runtime regression passed.");
