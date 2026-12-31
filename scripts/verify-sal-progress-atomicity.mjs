import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile("src/RegisterPage.tsx", "utf8");
const start = source.indexOf("async function saveProgress");
const end = source.indexOf("async function saveWorkExpense", start);
assert.ok(start >= 0 && end > start, "saveProgress handler must exist");
const handler = source.slice(start, end);

const validation = handler.indexOf("cumulativeAmount");
const insert = handler.indexOf('.from("condominium_work_progress").insert');
const update = handler.indexOf('.from("condominium_works").update({progress_percent:cumulative})');
assert.ok(validation >= 0 && insert >= 0 && validation < insert,
  "approved SAL amount must be validated before the SAL row is inserted");
assert.match(handler, /cumulativeAmount>approved\+0\.005/,
  "approved cumulative SAL amount guard must remain");
assert.ok(update > insert, "work progress must update after SAL insert");
assert.match(handler, /const \{error:progressUpdateError\}=await supabase\.from\("condominium_works"\)\.update/);
assert.match(handler, /if\(progressUpdateError\)throw progressUpdateError;/,
  "work progress update errors must not be silently ignored");

console.log("PASS: SAL amount validation precedes persistence and progress update errors are surfaced.");
