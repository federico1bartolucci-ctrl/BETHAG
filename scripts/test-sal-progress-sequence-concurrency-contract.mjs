import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { validateWorkProgressSequence } from "../src/lib/workProgressSequence.mjs";

const migrationName = "20261129093000_enforce_condominium_work_progress_sequence_under_concurrency.sql";
const migrationPath = "supabase/rebuild/proposed-forward-migrations/" + migrationName;
const migration = await readFile(migrationPath, "utf8");
const canonicalFiles = await readdir("supabase/migrations");

const snapshot = [
  { progress_no: 1, progress_date: "2026-01-10", percentage: 30 },
  { progress_no: 2, progress_date: "2026-02-10", percentage: 50 },
  { progress_no: 3, progress_date: "2026-03-10", percentage: 70 },
];

// Two administrators validate adjacent edits against the same stale snapshot.
// Each request passes alone, but the combined writes invert the cumulative order.
const firstEdit = validateWorkProgressSequence({
  rows: snapshot,
  progressNo: 1,
  progressDate: "2026-01-10",
  percentage: 50,
  isNew: false,
});
const secondEdit = validateWorkProgressSequence({
  rows: snapshot,
  progressNo: 2,
  progressDate: "2026-02-10",
  percentage: 30,
  isNew: false,
});
assert.equal(firstEdit.percentage, 50);
assert.equal(secondEdit.percentage, 30);
const combined = snapshot.map((row) => ({
  ...row,
  percentage: row.progress_no === 1
    ? firstEdit.percentage
    : row.progress_no === 2
      ? secondEdit.percentage
      : row.percentage,
}));
assert.ok(combined[0].percentage > combined[1].percentage);

assert.match(migration, /SELECT workspace_id, condominium_id, start_date, expected_end_date[\s\S]*?FROM public\.condominium_works[\s\S]*?FOR UPDATE/);
assert.match(migration, /BEFORE INSERT OR UPDATE OF workspace_id, condominium_id, work_id, progress_no, progress_date, percentage/);
assert.match(migration, /progress_no < NEW\.progress_no/);
assert.match(migration, /progress_no > NEW\.progress_no/);
assert.match(migration, /NEW\.percentage \+ 0\.000001 < v_previous\.percentage/);
assert.match(migration, /NEW\.percentage - 0\.000001 > v_next\.percentage/);
assert.match(migration, /NEW\.progress_date < v_work\.start_date/);
assert.match(migration, /NEW\.progress_date > v_work\.expected_end_date/);
assert.match(migration, /REVOKE ALL ON FUNCTION public\.validate_condominium_work_progress_sequence\(\)[\s\S]*?FROM PUBLIC, anon, authenticated, service_role/);
assert.ok(!canonicalFiles.includes(migrationName), "proposed migration must remain outside the frozen canonical chain");

const backend = await readFile("src/lib/bethagBackend.ts", "utf8");
const start = backend.indexOf("export async function saveCondominiumWorkProgress(");
const end = backend.indexOf("\nexport async function ", start + 1);
assert.ok(start >= 0 && end > start);
const save = backend.slice(start, end);
assert.match(save, /validateWorkProgressSequence\(/);
assert.match(save, /\.upsert\(/);

const packageJson = JSON.parse(await readFile("package.json", "utf8"));
const testName = "scripts/test-sal-progress-sequence-concurrency-contract.mjs";
assert.equal(packageJson.scripts.test.split(testName).length - 1, 1);

console.log("PASS: stale concurrent SAL edits reproduce a cumulative inversion; the proposed database trigger serializes and revalidates the sequence.");
