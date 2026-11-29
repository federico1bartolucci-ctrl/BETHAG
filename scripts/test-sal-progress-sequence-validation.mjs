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
assert.match(backendSource, /validateWorkProgressSequence\(/, "backend SAL save must use the same sequence validator");
assert.equal(packageJson.scripts.test.split(testName).length - 1, 1, "SAL sequence regression must be registered exactly once in npm test");

console.log("PASS: active Register and backend SAL flows enforce real dates, chronological order and cumulative percentage invariants.");
