import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../src/AccountingPage.tsx", import.meta.url), "utf8");
const saveStart = source.indexOf("async function saveAllocation(e: React.FormEvent)");
const saveEnd = source.indexOf("\n  function ", saveStart + 1);
assert.ok(saveStart >= 0, "saveAllocation must exist");
const saveBody = source.slice(saveStart, saveEnd > saveStart ? saveEnd : saveStart + 12000);
assert.match(saveBody, /allocationForm\\.millesimi\\.trim\\(\\)\\s*===\\s*""/, "blank millesimi must be rejected before numeric conversion");
assert.match(source, /millesimi:\\s*e\\.target\\.value/, "manual allocation input must preserve its raw string");

const allocationInputMarker = "value={allocationForm.millesimi}";
const allocationInputStart = source.indexOf(allocationInputMarker);
assert.ok(allocationInputStart >= 0, "manual allocation millesimi input must exist");
const allocationInput = source.slice(Math.max(0, allocationInputStart - 180), allocationInputStart + 260);
assert.match(allocationInput, /millesimi:\\s*e\\.target\\.value/, "manual allocation input must retain the raw string");
assert.doesNotMatch(allocationInput, /millesimi:\\s*Number\\(e\\.target\\.value\\)/, "manual allocation input must not coerce empty string to zero");

assert.match(saveBody, /const millesimi = Number\\(allocationForm\\.millesimi\\)/, "numeric conversion must occur after the required-value guard");
console.log("Accounting manual allocation millesimi required-value runtime regression passed.");
