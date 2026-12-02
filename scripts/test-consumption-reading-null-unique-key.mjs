import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const migrationPath = "supabase/rebuild/proposed-forward-migrations/20261202160000_guard_consumption_reading_nullable_unique_key.sql";
const baselineIndexesPath = "supabase/migrations/20261017000002_bethag_baseline_indexes_views.sql";
const accountingPath = "src/AccountingPage.tsx";
const packageJson = JSON.parse(await readFile("package.json", "utf8"));
const migration = await readFile(migrationPath, "utf8");
const baselineIndexes = await readFile(baselineIndexesPath, "utf8");
const accounting = await readFile(accountingPath, "utf8");

assert.equal(
  packageJson.scripts.test.split("scripts/test-consumption-reading-null-unique-key.mjs").length - 1,
  1,
  "the runtime regression must be registered exactly once in npm test",
);
assert.ok(
  accounting.includes('onConflict:"workspace_id,condominium_id,fiscal_year_id,unit_id,service_type,meter_code,period_start,period_end"'),
  "AccountingPage must retain the exact conflict target exercised by this regression",
);
assert.ok(accounting.includes("period_start:consumptionForm.period_start||null"), "empty period start must reach Postgres as NULL");
assert.ok(accounting.includes("period_end:consumptionForm.period_end||null"), "empty period end must reach Postgres as NULL");

const indexStart = baselineIndexes.indexOf("CREATE UNIQUE INDEX condominium_consumption_readings_unique_idx");
const indexEnd = baselineIndexes.indexOf(";", indexStart) + 1;
assert.ok(indexStart >= 0 && indexEnd > indexStart, "the exact baseline unique index must be extractable");
const baselineIndex = baselineIndexes.slice(indexStart, indexEnd);
assert.match(baselineIndex, /workspace_id, condominium_id, fiscal_year_id, unit_id, service_type, meter_code, period_start, period_end/);

assert.match(migration, /NULLS NOT DISTINCT/i);
assert.ok(
  migration.indexOf("CREATE UNIQUE INDEX condominium_consumption_readings_unique_nnd_idx") <
    migration.indexOf("DROP INDEX public.condominium_consumption_readings_unique_idx"),
  "the replacement index must be built before the old index is dropped",
);
assert.match(migration, /RENAME TO condominium_consumption_readings_unique_idx/);

const tableSql = `
  CREATE TABLE public.condominium_consumption_readings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL,
    condominium_id uuid NOT NULL,
    fiscal_year_id uuid,
    unit_id uuid NOT NULL,
    service_type text NOT NULL,
    meter_code text NOT NULL DEFAULT '',
    period_start date,
    period_end date,
    charge_amount numeric(14,2),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
`;

const ids = {
  workspace: "10000000-0000-4000-8000-000000000001",
  condominium: "20000000-0000-4000-8000-000000000001",
  fiscalYear: "30000000-0000-4000-8000-000000000001",
  unit: "40000000-0000-4000-8000-000000000001",
};

async function createBaselineDatabase() {
  const db = new PGlite();
  await db.exec(tableSql);
  await db.exec(baselineIndex);
  return db;
}

async function upsertReading(db, {
  fiscalYearId = ids.fiscalYear,
  meterCode,
  periodStart,
  periodEnd,
  chargeAmount,
}) {
  return db.query(
    `INSERT INTO public.condominium_consumption_readings
      (workspace_id, condominium_id, fiscal_year_id, unit_id, service_type, meter_code, period_start, period_end, charge_amount)
     VALUES ($1,$2,$3,$4,'Acqua',$5,$6,$7,$8)
     ON CONFLICT (workspace_id, condominium_id, fiscal_year_id, unit_id, service_type, meter_code, period_start, period_end)
     DO UPDATE SET charge_amount = EXCLUDED.charge_amount, updated_at = now()
     RETURNING id, charge_amount`,
    [ids.workspace, ids.condominium, fiscalYearId, ids.unit, meterCode, periodStart, periodEnd, chargeAmount],
  );
}

async function countRows(db) {
  const result = await db.query("SELECT count(*)::int AS count FROM public.condominium_consumption_readings");
  return result.rows[0].count;
}

// Reproduce the baseline defect: NULL period bounds do not conflict under the old index.
const legacyDb = await createBaselineDatabase();
try {
  const first = await upsertReading(legacyDb, {
    meterCode: "legacy-null-period",
    periodStart: null,
    periodEnd: null,
    chargeAmount: 10,
  });
  const retry = await upsertReading(legacyDb, {
    meterCode: "legacy-null-period",
    periodStart: null,
    periodEnd: null,
    chargeAmount: 20,
  });
  assert.notEqual(first.rows[0].id, retry.rows[0].id);
  assert.equal(await countRows(legacyDb), 2, "baseline upsert must reproduce the duplicate caused by NULLS DISTINCT");
  console.log("PASS baseline reproduction: nullable period bounds allowed a duplicate consumption reading.");
} finally {
  await legacyDb.close();
}

// Apply the exact forward-only migration and verify ON CONFLICT updates the existing row.
const fixedDb = await createBaselineDatabase();
try {
  const first = await upsertReading(fixedDb, {
    meterCode: "null-period",
    periodStart: null,
    periodEnd: null,
    chargeAmount: 10,
  });
  await fixedDb.exec(migration);
  const retry = await upsertReading(fixedDb, {
    meterCode: "null-period",
    periodStart: null,
    periodEnd: null,
    chargeAmount: 20,
  });
  assert.equal(retry.rows[0].id, first.rows[0].id, "retry with NULL period bounds must update the original row");
  assert.equal(Number(retry.rows[0].charge_amount), 20);
  assert.equal(await countRows(fixedDb), 1);

  const nullableCases = [
    { meterCode: "null-start", periodStart: null, periodEnd: "2026-01-31", fiscalYearId: ids.fiscalYear },
    { meterCode: "null-end", periodStart: "2026-01-01", periodEnd: null, fiscalYearId: ids.fiscalYear },
    { meterCode: "null-fiscal-year", periodStart: null, periodEnd: null, fiscalYearId: null },
    { meterCode: "fully-specified", periodStart: "2026-02-01", periodEnd: "2026-02-28", fiscalYearId: ids.fiscalYear },
  ];
  for (const item of nullableCases) {
    const original = await upsertReading(fixedDb, { ...item, chargeAmount: 30 });
    const updated = await upsertReading(fixedDb, { ...item, chargeAmount: 40 });
    assert.equal(updated.rows[0].id, original.rows[0].id, `nullable conflict key must reconcile for ${item.meterCode}`);
    assert.equal(Number(updated.rows[0].charge_amount), 40);
  }
  assert.equal(await countRows(fixedDb), 5, "each logical reading must occupy exactly one row after retry");

  const indexState = await fixedDb.query(
    `SELECT i.indnullsnotdistinct
       FROM pg_index i
       JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relname = 'condominium_consumption_readings_unique_idx'`,
  );
  assert.equal(indexState.rows.length, 1);
  assert.equal(indexState.rows[0].indnullsnotdistinct, true, "the canonical index name must now use NULLS NOT DISTINCT");
  console.log("PASS runtime: NULLS NOT DISTINCT upsert prevents duplicates for NULL start/end/fiscal-year values and preserves fully specified keys.");
} finally {
  await fixedDb.close();
}

// Existing duplicate rows must block the migration without dropping the old index or deleting data.
const duplicateDb = await createBaselineDatabase();
try {
  await duplicateDb.query(
    `INSERT INTO public.condominium_consumption_readings
      (workspace_id, condominium_id, fiscal_year_id, unit_id, service_type, meter_code, period_start, period_end, charge_amount)
     VALUES ($1,$2,$3,$4,'Acqua','pre-existing-duplicate',NULL,NULL,10),
            ($1,$2,$3,$4,'Acqua','pre-existing-duplicate',NULL,NULL,20)`,
    [ids.workspace, ids.condominium, ids.fiscalYear, ids.unit],
  );
  await assert.rejects(dbExecMigration(duplicateDb, migration), /could not create unique index|duplicate key/i);
  const oldIndex = await duplicateDb.query(
    "SELECT indexname FROM pg_indexes WHERE schemaname='public' AND indexname='condominium_consumption_readings_unique_idx'",
  );
  const replacementIndex = await duplicateDb.query(
    "SELECT indexname FROM pg_indexes WHERE schemaname='public' AND indexname='condominium_consumption_readings_unique_nnd_idx'",
  );
  assert.equal(oldIndex.rows.length, 1, "failed replacement must preserve the original index");
  assert.equal(replacementIndex.rows.length, 0, "failed replacement must not leave a partial replacement index");
  assert.equal(await countRows(duplicateDb), 2, "migration failure must preserve every pre-existing row for manual review");
  console.log("PASS safety: pre-existing NULL-key duplicates block migration and leave the original index and data untouched.");
} finally {
  await duplicateDb.close();
}

async function dbExecMigration(db, sql) {
  return db.exec(sql);
}

console.log("Consumption reading nullable unique-key runtime regression: PASS.");
