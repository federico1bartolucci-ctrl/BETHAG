import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const source = await readFile("src/RegisterPage.tsx", "utf8");
const start = source.indexOf("async function saveProgress(");
assert.notEqual(start, -1, "saveProgress exists");
const end = source.indexOf(" async function saveWorkExpense(", start);
assert.notEqual(end, -1, "saveProgress boundary exists");
const fn = source.slice(start, end);
const insertAt = fn.indexOf("await insertWorkProgressRecord(");
assert.notEqual(insertAt, -1, "SAL insert helper exists");
assert.match(fn, /validateWorkProgressSequence\(/, "SAL sequence and date validation must precede insert");
assert.ok(fn.indexOf("cumulativeAmount") >= 0, "cumulative SAL budget validation must exist");
assert.ok(fn.indexOf("cumulativeAmount") < insertAt, "budget validation must precede insert");
assert.ok(fn.indexOf("paidAmount>amount+0.005") < insertAt, "paid amount validation must precede insert");
assert.ok(fn.indexOf("validateWorkProgressSequence(") < insertAt, "sequence validation must precede insert");
assert.ok(fn.indexOf("await load()") > insertAt, "successful insert must refresh the register");
assert.doesNotMatch(fn, /from\("condominium_works"\)\.update\(\{progress_percent:/,
  "client must not overwrite the database-triggered cumulative SAL summary");
assert.doesNotMatch(fn, /const \{error:ue\}/,
  "the client must not issue a second work-summary update after the atomic SAL insert");
console.log("PASS: SAL pre-insert validation, shared sequence checks and database-owned summary guards.");
