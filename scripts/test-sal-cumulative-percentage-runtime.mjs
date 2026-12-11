import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const migrationPath = "supabase/rebuild/proposed-forward-migrations/20261123050000_atomic_work_progress_payment_registration.sql";
const migration = await readFile(migrationPath, "utf8");
const signature = "CREATE OR REPLACE FUNCTION public.create_condominium_work_progress_atomic(";
const start = migration.indexOf(signature);
assert.ok(start >= 0, "atomic cumulative SAL creation function must exist");
const bodyStart = migration.indexOf("AS $function$", start);
assert.ok(bodyStart > start, "atomic SAL function body must exist");
const bodyEnd = migration.indexOf("$function$;", bodyStart + "AS $function$".length);
assert.ok(bodyEnd > bodyStart, "atomic SAL function body must close");
const functionSql = migration.slice(start, bodyEnd + "$function$;".length);

const db = new PGlite();
const workspace = "11111111-1111-4111-8111-111111111111";
const condominium = "22222222-2222-4222-8222-222222222222";
const work = "33333333-3333-4333-8333-333333333333";
const boundaryWork = "44444444-4444-4444-8444-444444444444";
const today = "2026-01-01";

try {
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE TABLE public.condominium_works (
      id uuid PRIMARY KEY,
      workspace_id uuid NOT NULL,
      condominium_id uuid NOT NULL,
      approved_amount numeric NOT NULL DEFAULT 0,
      progress_percent numeric NOT NULL DEFAULT 0
    );
    CREATE TABLE public.condominium_work_progress (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      workspace_id uuid NOT NULL,
      condominium_id uuid NOT NULL,
      work_id uuid NOT NULL,
      progress_no integer NOT NULL,
      progress_date date NOT NULL,
      title text NOT NULL,
      status text NOT NULL,
      percentage numeric,
      amount numeric NOT NULL DEFAULT 0,
      paid_amount numeric NOT NULL DEFAULT 0,
      notes text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(work_id, progress_no)
    );
  `);
  await db.exec(functionSql);
  await db.query(
    "INSERT INTO public.condominium_works(id,workspace_id,condominium_id,approved_amount) VALUES ($1,$2,$3,1000),($4,$2,$3,1000)",
    [work, workspace, condominium, boundaryWork],
  );

  const createSal = (workId, progressNo, progressDate, percentage) =>
    db.query(
      "SELECT public.create_condominium_work_progress_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS id",
      [workspace, condominium, workId, progressNo, progressDate, "SAL " + progressNo, "Presentato", percentage, 0, 0, "runtime regression"],
    );
  const summary = async (workId) => Number((await db.query(
    "SELECT progress_percent FROM public.condominium_works WHERE id=$1", [workId],
  )).rows[0].progress_percent);
  const count = async (workId) => Number((await db.query(
    "SELECT count(*)::int AS n FROM public.condominium_work_progress WHERE work_id=$1", [workId],
  )).rows[0].n);

  await createSal(work, 1, "2026-01-01", 30);
  await createSal(work, 2, "2026-02-01", 50);
  await createSal(work, 3, "2026-03-01", 70);
  assert.equal(await summary(work), 70, "work summary must equal the latest cumulative snapshot, not the sum");

  const beforeDecrease = await count(work);
  await assert.rejects(
    () => createSal(work, 4, "2026-04-01", 60),
    /percentuale del SAL non può diminuire/i,
  );
  assert.equal(await count(work), beforeDecrease, "a decreasing later snapshot must not be inserted");

  await createSal(work, 5, "2026-02-15", 55);
  assert.equal(await summary(work), 70, "inserting a valid intermediate snapshot must preserve the latest summary");
  const beforeAboveNext = await count(work);
  await assert.rejects(
    () => createSal(work, 6, "2026-02-20", 75),
    /percentuale del SAL non può superare il SAL successivo/i,
  );
  assert.equal(await count(work), beforeAboveNext, "an intermediate snapshot above its next chronological neighbour must not be inserted");

  await createSal(boundaryWork, 1, "2026-01-01", 0);
  await createSal(boundaryWork, 2, "2026-02-01", 100);
  assert.equal(await summary(boundaryWork), 100, "0 and 100 percent boundaries must be accepted");
  for (const invalid of [-0.01, 100.01, null]) {
    await assert.rejects(() => createSal(boundaryWork, 3, "2026-03-01", invalid));
  }
  assert.equal(await count(boundaryWork), 2, "invalid percentages must not create rows");

  console.log("PASS runtime cumulative SAL regression: 30/50/70 snapshots, latest summary, monotonicity, intermediate insertion, and percentage boundaries.");
} finally {
  await db.close();
}
