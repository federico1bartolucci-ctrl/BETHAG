import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { validateWorkProgressSequence } from "../src/lib/workProgressSequence.mjs";

const testName = "scripts/test-sal-progress-sequence-validation.mjs";

const rows = [
  { progress_no: 1, progress_date: "2026-01-10", percentage: 30 },
  { progress_no: 3, progress_date: "2026-03-10", percentage: 70 },
];

assert.deepEqual(
  validateWorkProgressSequence({
    rows,
    progressNo: 2,
    progressDate: "2026-02-10",
    percentage: 50,
    workStartDate: "2026-01-01",
    expectedEndDate: "2026-12-31",
    isNew: true,
  }),
  { progressNo: 2, progressDate: "2026-02-10", percentage: 50 },
  "a valid SAL inserted between existing milestones must be accepted"
);

const validBoundaryPercentages = [0, 100];
for (const percentage of validBoundaryPercentages) {
  assert.equal(
    validateWorkProgressSequence({ rows: [], progressNo: 1, progressDate: "2026-02-10", percentage }).percentage,
    percentage,
    `boundary percentage ${percentage} must be accepted`,
  );
}
assert.equal(
  validateWorkProgressSequence({ rows: [], progressNo: 1, progressDate: "2026-02-10", percentage: "50" }).percentage,
  50,
  "a numeric percentage string remains supported",
);

const invalidPercentages = [-0.01, 100.01, NaN, Infinity, -Infinity, "abc", "", "   ", null, undefined, true];
for (const percentage of invalidPercentages) {
  assert.throws(
    () => validateWorkProgressSequence({ rows: [], progressNo: 1, progressDate: "2026-02-10", percentage }),
    /percentuale del SAL deve essere un numero compreso tra 0 e 100/,
    `invalid percentage ${String(percentage)} must be rejected rather than clamped to a valid value`,
  );
}

for (const percentage of [-0.01, 100.01, NaN, "invalid", null, undefined]) {
  assert.throws(
    () => validateWorkProgressSequence({
      rows: [{ progress_no: 1, progress_date: "2026-01-10", percentage }],
      progressNo: 2,
      progressDate: "2026-02-10",
      percentage: 50,
    }),
    /percentuale di un SAL esistente/,
    `malformed stored percentage ${String(percentage)} must fail closed`,
  );
}

assert.throws(
  () => validateWorkProgressSequence({ rows, progressNo: 2, progressDate: "2026-02-10", percentage: 20 }),
  /percentuale del SAL non può essere inferiore/,
  "a cumulative percentage below the previous SAL must be rejected"
);
assert.throws(
  () => validateWorkProgressSequence({ rows, progressNo: 2, progressDate: "2026-02-10", percentage: 80 }),
  /percentuale del SAL non può essere superiore/,
  "a cumulative percentage above the next SAL must be rejected"
);
assert.throws(
  () => validateWorkProgressSequence({ rows, progressNo: 2, progressDate: "2026-01-09", percentage: 50 }),
  /data del SAL non può essere precedente/,
  "a SAL dated before its predecessor must be rejected"
);
assert.throws(
  () => validateWorkProgressSequence({ rows, progressNo: 2, progressDate: "2026-03-11", percentage: 50 }),
  /data del SAL non può essere successiva/,
  "a SAL dated after its successor must be rejected"
);
assert.throws(
  () => validateWorkProgressSequence({ rows, progressNo: 5, progressDate: "2026-04-10", percentage: 80 }),
  /numerazione dei SAL deve essere progressiva/,
  "a new SAL cannot skip a preceding number"
);
assert.throws(
  () => validateWorkProgressSequence({ rows: [], progressNo: 5, progressDate: "2026-01-10", percentage: 10, isNew: true }),
  /numerazione dei SAL deve essere progressiva/,
  "the first SAL must be numbered 1 even when no preceding row exists"
);
assert.throws(
  () => validateWorkProgressSequence({ rows: [], progressNo: 1, progressDate: "2026-02-31", percentage: 10 }),
  /data del SAL non è valida/,
  "impossible calendar dates must be rejected"
);
assert.throws(
  () => validateWorkProgressSequence({ rows: [], progressNo: 1, progressDate: "2025-12-31", percentage: 10, workStartDate: "2026-01-01" }),
  /precedente alla data di inizio/,
  "a SAL cannot precede the work start date"
);
assert.throws(
  () => validateWorkProgressSequence({ rows: [], progressNo: 1, progressDate: "2027-01-01", percentage: 10, expectedEndDate: "2026-12-31" }),
  /supera la data di fine prevista/,
  "a SAL cannot exceed the expected work end date"
);
assert.throws(
  () => validateWorkProgressSequence({ rows: [], progressNo: 1.5, progressDate: "2026-01-01", percentage: 10 }),
  /numero del SAL deve essere un intero/,
  "fractional SAL numbers must be rejected"
);
assert.equal(
  validateWorkProgressSequence({ rows: [{ progress_no: 2, progress_date: "2026-02-10", percentage: 50 }], progressNo: 2, progressDate: "2026-02-10", percentage: 50, isNew: false }).percentage,
  50,
  "editing an existing SAL must exclude itself from neighbour checks"
);

const registerSource = await readFile(new URL("../src/RegisterPage.tsx", import.meta.url), "utf8");
const backendSource = await readFile(new URL("../src/lib/bethagBackend.ts", import.meta.url), "utf8");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const start = registerSource.indexOf("async function saveProgress(");
const end = registerSource.indexOf("async function saveWorkExpense", start);
assert.ok(start >= 0 && end > start, "active Register SAL handler must exist");
assert.match(registerSource.slice(start, end), /validateWorkProgressSequence\(/, "active Register SAL insert must validate date and cumulative sequence");
assert.match(registerSource.slice(start, end), /const percentage=progressForm\.percentage;/, "active Register must pass the uncoerced percentage input to the shared range validator");
assert.match(registerSource, /percentage:e\.target\.value/, "active Register must preserve an empty percentage input instead of coercing it to zero");
assert.doesNotMatch(registerSource, /percentage:Number\(e\.target\.value\)/, "active Register must not coerce a blank percentage field to zero before validation");
assert.doesNotMatch(registerSource.slice(start, end), /Math\.min\(100,\s*Math\.max\(0,/, "active Register must not silently clamp out-of-range percentages");
assert.match(backendSource, /validateWorkProgressSequence\(/, "backend SAL save must use the same sequence validator");
const backendStart = backendSource.indexOf("export async function saveCondominiumWorkProgress(");
const backendEnd = backendSource.indexOf("\nexport async function ", backendStart + 1);
assert.ok(backendStart >= 0 && backendEnd > backendStart, "backend SAL save boundaries exist");
assert.match(backendSource.slice(backendStart, backendEnd), /percentage:\s*input\.percentage/, "backend must pass the unmodified percentage into the shared validator");
assert.equal(packageJson.scripts.test.split(testName).length - 1, 1, "SAL sequence regression must be registered exactly once in npm test");

console.log("PASS: active Register and backend SAL flows enforce real dates, chronological order and cumulative percentage invariants.");
