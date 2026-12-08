import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/RegisterPage.tsx", import.meta.url), "utf8");
const start = source.indexOf("showSupplierForm&&");
assert.notEqual(start, -1, "supplier modal must exist");
const end = source.indexOf("</form></div>}", start);
assert.notEqual(end, -1, "supplier modal must have a bounded form");
const modal = source.slice(start, end);

assert.match(modal, /value=\\{supplierForm\\.business_name\\}/);
assert.match(modal, /value=\\{supplierForm\\.contract_start\\}/);
assert.match(modal, /value=\\{supplierForm\\.contract_end\\}/);
assert.doesNotMatch(modal, /workForm\\./, "supplier modal must not read or mutate work form state");
assert.doesNotMatch(modal, /funds\\.filter/, "supplier modal must not render work-fund options");

console.log("Register supplier form scope regression: PASS");
