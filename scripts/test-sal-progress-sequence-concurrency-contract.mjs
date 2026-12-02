import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { validateWorkProgressSequence } from "../src/lib/workProgressSequence.mjs";

const migrationName = "20261129093000_enforce_condominium_work_progress_sequence_under_concurrency.sql";
const migrationPath = "supabase/rebuild/proposed-forward-migrations/" + migrationName;
const migration = await readFile(migrationPath, "utf8");
const canonicalFiles = await readdir("supabase/migrations");
const postgresConcurrencySource = await readFile("scripts/test-postgres-sal-progress-sequence-concurrency.mjs", "utf8");
assert.match(
  migration,
  /CREATE OR REPLACE FUNCTION public\.validate_condominium_work_progress_sequence\(\)[\s\S]*?LANGUAGE plpgsql\s+VOLATILE/,
  "the child trigger must be VOLATILE so post-lock validation obtains a fresh READ COMMITTED snapshot",
);
assert.match(
  migration,
  /CREATE OR REPLACE FUNCTION public\.validate_condominium_work_progress_parent_update\(\)[\s\S]*?LANGUAGE plpgsql\s+VOLATILE/,
  "the parent trigger must be VOLATILE so post-lock validation obtains a fresh READ COMMITTED snapshot",
);
assert.match(postgresConcurrencySource, /child-insert-first parent-update race/);
assert.match(postgresConcurrencySource, /parent-update-first child-insert race/);
assert.match(postgresConcurrencySource, /wait_event_type='Lock'/);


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
assert.throws(
  () => validateWorkProgressSequence({
    rows: [],
    progressNo: 5,
    progressDate: "2026-01-10",
    percentage: 10,
    isNew: true,
  }),
  /numerazione dei SAL deve essere progressiva/,
  "the first SAL must start at number 1",
);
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

assert.match(migration, /CREATE OR REPLACE FUNCTION public\.validate_condominium_work_progress_parent_update/);
assert.match(migration, /BEFORE UPDATE OF workspace_id, condominium_id, start_date, expected_end_date[\s\S]*?ON public\.condominium_works/);
assert.match(migration, /progress_date < NEW\.start_date/);
assert.match(migration, /progress_date > NEW\.expected_end_date/);
assert.match(migration, /REVOKE ALL ON FUNCTION public\.validate_condominium_work_progress_parent_update\(\)[\s\S]*?FROM PUBLIC, anon, authenticated, service_role/);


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


// Execute the actual proposed migration in isolated in-memory PostgreSQL.
// Parent work edits must not invalidate already-persisted SAL rows.
{
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE service_role NOLOGIN;
      CREATE TABLE public.condominium_works (
        id uuid PRIMARY KEY,
        workspace_id uuid NOT NULL,
        condominium_id uuid NOT NULL,
        start_date date,
        expected_end_date date
      );
      CREATE TABLE public.condominium_work_progress (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        workspace_id uuid NOT NULL,
        condominium_id uuid NOT NULL,
        work_id uuid NOT NULL REFERENCES public.condominium_works(id) ON DELETE CASCADE,
        progress_no integer NOT NULL CHECK (progress_no > 0),
        progress_date date NOT NULL,
        percentage numeric NOT NULL CHECK (percentage >= 0 AND percentage <= 100),
        CONSTRAINT condominium_work_progress_work_id_progress_no_key UNIQUE (work_id, progress_no)
      );
    `);
    await db.exec(migration);
    const workspace = "11111111-1111-4111-8111-111111111111";
    const condominium = "22222222-2222-4222-8222-222222222222";
    const work = "33333333-3333-4333-8333-333333333333";
    await db.query(
      "INSERT INTO public.condominium_works(id,workspace_id,condominium_id,start_date,expected_end_date) VALUES ($1,$2,$3,'2026-01-01','2026-12-31')",
      [work, workspace, condominium],
    );
    await db.query(
      "INSERT INTO public.condominium_work_progress(id,workspace_id,condominium_id,work_id,progress_no,progress_date,percentage) VALUES " +
      "('44444444-4444-4444-8444-444444444441',$1,$2,$3,1,'2026-01-10',30)," +
      "('44444444-4444-4444-8444-444444444442',$1,$2,$3,2,'2026-02-10',50)," +
      "('44444444-4444-4444-8444-444444444443',$1,$2,$3,3,'2026-03-10',70)",
      [workspace, condominium, work],
    );

    // Direct row renumbering must not create gaps in an already-persisted SAL sequence.
    await assert.rejects(
      db.query(
        "UPDATE public.condominium_work_progress SET progress_no=4 WHERE id=$1",
        ["44444444-4444-4444-8444-444444444442"],
      ),
      /Non è consentito modificare il numero di un SAL esistente/i,
    );
    const persistedNumbers = await db.query(
      "SELECT string_agg(progress_no::text, ',' ORDER BY progress_no) AS numbers FROM public.condominium_work_progress WHERE work_id=$1",
      [work],
    );
    assert.equal(persistedNumbers.rows[0].numbers, "1,2,3",
      "a rejected direct renumber must leave the existing SAL sequence contiguous");

    const firstOnlyWork = "77777777-7777-4777-8777-777777777771";
    await db.query(
      "INSERT INTO public.condominium_works(id,workspace_id,condominium_id,start_date,expected_end_date) VALUES ($1,$2,$3,'2026-01-01','2026-12-31')",
      [firstOnlyWork, workspace, condominium],
    );
    await assert.rejects(
      db.query(
        "INSERT INTO public.condominium_work_progress(workspace_id,condominium_id,work_id,progress_no,progress_date,percentage) VALUES ($1,$2,$3,5,'2026-01-10',10)",
        [workspace, condominium, firstOnlyWork],
      ),
      /Il primo SAL deve essere numerato 1/i,
    );
    await db.query(
      "INSERT INTO public.condominium_work_progress(workspace_id,condominium_id,work_id,progress_no,progress_date,percentage) VALUES ($1,$2,$3,1,'2026-01-10',10)",
      [workspace, condominium, firstOnlyWork],
    );

    await assert.rejects(
      db.query("UPDATE public.condominium_works SET start_date='2026-01-11' WHERE id=$1", [work]),
      /nuova data di inizio del lavoro renderebbe precedente un SAL esistente/i,
    );
    await assert.rejects(
      db.query("UPDATE public.condominium_works SET expected_end_date='2026-03-09' WHERE id=$1", [work]),
      /nuova data di fine prevista escluderebbe un SAL esistente/i,
    );
    await assert.rejects(
      db.query("UPDATE public.condominium_works SET workspace_id='66666666-6666-4666-8666-666666666666' WHERE id=$1", [work]),
      /non può cambiare workspace o condominio/i,
    );
    await assert.rejects(
      db.query("UPDATE public.condominium_works SET condominium_id='55555555-5555-4555-8555-555555555555' WHERE id=$1", [work]),
      /non può cambiare workspace o condominio/i,
    );
    await assert.rejects(
      db.query("UPDATE public.condominium_works SET start_date='2027-01-01' WHERE id=$1", [work]),
      /data di inizio del lavoro non può essere successiva alla fine prevista/i,
    );

    await db.query(
      "UPDATE public.condominium_works SET start_date='2026-01-05', expected_end_date='2027-01-01' WHERE id=$1",
      [work],
    );
    const parent = await db.query(
      "SELECT workspace_id, condominium_id, start_date::text, expected_end_date::text FROM public.condominium_works WHERE id=$1",
      [work],
    );
    assert.deepEqual(parent.rows[0], {
      workspace_id: workspace,
      condominium_id: condominium,
      start_date: "2026-01-05",
      expected_end_date: "2027-01-01",
    });
    const childCount = await db.query(
      "SELECT count(*)::int AS count FROM public.condominium_work_progress WHERE work_id=$1",
      [work],
    );
    assert.equal(childCount.rows[0].count, 3, "rejected parent edits must not modify or delete existing SAL rows");
  } finally {
    await db.close();
  }
}
console.log("PASS runtime: parent work date and workspace/condominium edits cannot invalidate existing SAL rows.");
