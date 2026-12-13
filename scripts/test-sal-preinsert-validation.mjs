import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const registerSource = await readFile("src/RegisterPage.tsx", "utf8");
const insertHelper = await readFile("src/lib/insertWorkProgressRecord.mjs", "utf8");

const start = registerSource.indexOf("async function saveProgress(");
const end = registerSource.indexOf("async function saveWorkExpense", start);
assert.ok(start >= 0 && end > start, "active Register SAL handler exists");
const handler = registerSource.slice(start, end);

const insertAt = handler.indexOf("await insertWorkProgressRecord(");
assert.notEqual(insertAt, -1, "SAL insert helper is called");
assert.match(handler, /validateWorkProgressSequence\(/, "SAL sequence/date validation runs before persistence");
assert.match(handler, /const amount=Number\(progressForm\.amount\)\|\|0/);
assert.match(handler, /const paidAmount=Number\(progressForm\.paid_amount\)\|\|0/);
assert.ok(handler.indexOf("if(amount<0||paidAmount<0)") >= 0 &&
  handler.indexOf("if(amount<0||paidAmount<0)") < insertAt,
  "negative amount validation must precede persistence");
assert.ok(handler.indexOf("if(paidAmount>amount+0.005)") >= 0 &&
  handler.indexOf("if(paidAmount>amount+0.005)") < insertAt,
  "paid amount validation must precede persistence");
assert.ok(handler.indexOf("const cumulativeAmount=") >= 0 &&
  handler.indexOf("const cumulativeAmount=") < insertAt,
  "cumulative approved-budget validation must precede persistence");
assert.ok(handler.indexOf("if(approved>0&&cumulativeAmount>approved+0.005)") >= 0 &&
  handler.indexOf("if(approved>0&&cumulativeAmount>approved+0.005)") < insertAt,
  "approved-budget limit must be checked before insert");
assert.doesNotMatch(handler, /\.from\(["']condominium_work_progress["']\)\.insert\(/,
  "Register must route inserts through the shared helper");

assert.match(insertHelper, /\.from\(["']condominium_work_progress["']\)\s*\.insert\(payload\)/,
  "shared helper inserts the validated SAL payload");
assert.match(insertHelper, /if\(error\)throw error/,
  "shared helper propagates persistence errors");

console.log("PASS: SAL sequence, amount and cumulative-budget validation precede the shared insert helper; persistence errors are propagated.");
