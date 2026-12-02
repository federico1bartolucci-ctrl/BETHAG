import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";

const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL is required");
const target = new URL(databaseUrl);
assert.ok(["localhost", "127.0.0.1", "::1"].includes(target.hostname), "Only disposable local PostgreSQL is allowed");
assert.equal(target.pathname, "/bethag_sal_progress_sequence_test", "Refusing any database other than the dedicated SAL concurrency test database");
assert.ok(!/supabase\\.co|tctcgptrsmvgajqjgnev|jhuyhlzzydcgghrzeexn/i.test(databaseUrl), "Remote Supabase URL refused");

function psql(sql) {
  return execFileSync("psql", ["-X", "--no-psqlrc", "--dbname", databaseUrl, "-v", "ON_ERROR_STOP=1", "-A", "-t"], {
    input: sql,
    encoding: "utf8",
    env: process.env,
    maxBuffer: 10 * 1024 * 1024,
  }).trim();
}

function psqlAsync(sql, readyMarker = null) {
  let resolveReady;
  const ready = new Promise((resolve) => { resolveReady = resolve; });
  const done = new Promise((resolve, reject) => {
    const child = spawn("psql", ["-X", "--no-psqlrc", "--dbname", databaseUrl, "-v", "ON_ERROR_STOP=1", "-A", "-t"], {
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
      if (readyMarker && stdout.includes(readyMarker)) resolveReady();
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", (error) => { resolveReady(); reject(error); });
    child.on("close", (code) => {
      resolveReady();
      code === 0
        ? resolve(stdout.trim())
        : reject(new Error("psql exited " + code + ": " + (stderr || stdout)));
    });
    child.stdin.end(sql);
  });
  return { ready, done };
}

async function waitForBlockedStatement(queryPrefix, description, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const waiting = Number(psql(
      "SELECT count(*) FROM pg_stat_activity " +
      "WHERE state='active' AND wait_event_type='Lock' " +
      "AND query LIKE '" + queryPrefix + "%';"
    ));
    if (waiting > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(description + " did not wait on the shared parent-row lock");
}

async function assertSerializedInterleaving({
  firstSql,
  firstMarker,
  secondSql,
  secondMarker,
  blockedQueryPrefix,
  secondFailurePattern,
  description,
}) {
  const first = psqlAsync(firstSql, firstMarker);
  await first.ready;
  const second = psqlAsync(secondSql, secondMarker);
  await second.ready;

  let lockObservationError = null;
  try {
    await waitForBlockedStatement(blockedQueryPrefix, description);
  } catch (error) {
    lockObservationError = error;
  }

  const [firstResult, secondResult] = await Promise.allSettled([first.done, second.done]);
  assert.equal(firstResult.status, "fulfilled", description + ": lock holder must commit");
  assert.equal(secondResult.status, "rejected", description + ": conflicting transaction must be rejected");
  assert.match(secondResult.reason.message, secondFailurePattern, description + ": waiter must revalidate against committed state");
  if (lockObservationError) throw lockObservationError;
}

function expectedSqlFailure(sql, pattern) {
  let failure = null;
  try {
    psql(sql);
  } catch (error) {
    failure = error;
  }
  assert.ok(failure, "SQL statement was expected to fail");
  assert.match(String(failure.stderr || failure.message), pattern);
}

const migration = await readFile(
  "supabase/rebuild/proposed-forward-migrations/20261129093000_enforce_condominium_work_progress_sequence_under_concurrency.sql",
  "utf8",
);

psql("DO $roles$ BEGIN " +
  "IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF; " +
  "IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF; " +
  "IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF; " +
  "END $roles$;" +
  "CREATE TABLE public.condominium_works (" +
  "id uuid PRIMARY KEY, workspace_id uuid NOT NULL, condominium_id uuid NOT NULL, start_date date, expected_end_date date);" +
  "CREATE TABLE public.condominium_work_progress (" +
  "id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, condominium_id uuid NOT NULL, " +
  "work_id uuid NOT NULL REFERENCES public.condominium_works(id) ON DELETE CASCADE, " +
  "progress_no integer NOT NULL CHECK (progress_no > 0), progress_date date NOT NULL, " +
  "percentage numeric NOT NULL CHECK (percentage >= 0 AND percentage <= 100), " +
  "CONSTRAINT condominium_work_progress_work_id_progress_no_key UNIQUE (work_id, progress_no));"
);

psql(migration);

const workspace = "11111111-1111-4111-8111-111111111111";
const condominium = "22222222-2222-4222-8222-222222222222";
const work = "33333333-3333-4333-8333-333333333333";
const sal1 = "44444444-4444-4444-8444-444444444441";
const sal2 = "44444444-4444-4444-8444-444444444442";
const sal3 = "44444444-4444-4444-8444-444444444443";

psql("INSERT INTO public.condominium_works(id,workspace_id,condominium_id,start_date,expected_end_date) VALUES ('" +
  work + "','" + workspace + "','" + condominium + "','2026-01-01','2026-12-31');" +
  "INSERT INTO public.condominium_work_progress(id,workspace_id,condominium_id,work_id,progress_no,progress_date,percentage) VALUES ('" +
  sal1 + "','" + workspace + "','" + condominium + "','" + work + "',1,'2026-01-10',30);" +
  "INSERT INTO public.condominium_work_progress(id,workspace_id,condominium_id,work_id,progress_no,progress_date,percentage) VALUES ('" +
  sal2 + "','" + workspace + "','" + condominium + "','" + work + "',2,'2026-02-10',50);" +
  "INSERT INTO public.condominium_work_progress(id,workspace_id,condominium_id,work_id,progress_no,progress_date,percentage) VALUES ('" +
  sal3 + "','" + workspace + "','" + condominium + "','" + work + "',3,'2026-03-10',70);"
);

expectedSqlFailure(
  "UPDATE public.condominium_work_progress SET progress_no=4 WHERE id='" + sal3 + "';",
  /Non è consentito modificare il numero di un SAL esistente/i,
);
assert.equal(
  psql("SELECT string_agg(progress_no::text, ',' ORDER BY progress_no) FROM public.condominium_work_progress WHERE work_id='" + work + "';"),
  "1,2,3",
  "a rejected direct renumber must leave the PostgreSQL SAL sequence contiguous",
);

const firstOnlyWork = "77777777-7777-4777-8777-777777777771";
psql("INSERT INTO public.condominium_works(id,workspace_id,condominium_id,start_date,expected_end_date) VALUES ('" +
  firstOnlyWork + "','" + workspace + "','" + condominium + "','2026-01-01','2026-12-31');");
expectedSqlFailure(
  "INSERT INTO public.condominium_work_progress(workspace_id,condominium_id,work_id,progress_no,progress_date,percentage) " +
  "VALUES ('" + workspace + "','" + condominium + "','" + firstOnlyWork + "',5,'2026-01-10',10);",
  /Il primo SAL deve essere numerato 1/i,
);
psql("INSERT INTO public.condominium_work_progress(workspace_id,condominium_id,work_id,progress_no,progress_date,percentage) " +
  "VALUES ('" + workspace + "','" + condominium + "','" + firstOnlyWork + "',1,'2026-01-10',10);");
assert.equal(
  psql("SELECT progress_no FROM public.condominium_work_progress WHERE work_id='" + firstOnlyWork + "';"),
  "1",
  "the first persisted SAL must be number 1",
);

const firstSql = "BEGIN;" +
  "UPDATE public.condominium_work_progress SET percentage=50 WHERE id='" + sal1 + "';" +
  "SELECT 'BETHAG_SAL_PARENT_LOCK_HELD';" +
  "SELECT pg_sleep(1);" +
  "COMMIT;";
const first = psqlAsync(firstSql, "BETHAG_SAL_PARENT_LOCK_HELD");
await first.ready;

const secondSql = "BEGIN;" +
  "UPDATE public.condominium_work_progress SET percentage=30 WHERE id='" + sal2 + "';" +
  "COMMIT;";
const second = psqlAsync(secondSql);
const [firstResult, secondResult] = await Promise.allSettled([first.done, second.done]);
assert.equal(firstResult.status, "fulfilled", "first serialized SAL update must commit");
assert.equal(secondResult.status, "rejected", "second stale-snapshot SAL update must be rejected");
assert.match(secondResult.reason.message, /percentuale del SAL non può essere inferiore a quella del SAL precedente/);

const finalSequence = JSON.parse(psql(
  "SELECT json_agg(percentage::numeric ORDER BY progress_no)::text " +
  "FROM public.condominium_work_progress WHERE work_id='" + work + "';"
));
assert.deepEqual(finalSequence, [50, 50, 70], "the committed sequence must remain cumulative after concurrent edits");

psql("INSERT INTO public.condominium_work_progress(workspace_id,condominium_id,work_id,progress_no,progress_date,percentage) " +
  "VALUES ('" + workspace + "','" + condominium + "','" + work + "',4,'2026-04-10',80);");
expectedSqlFailure(
  "INSERT INTO public.condominium_work_progress(workspace_id,condominium_id,work_id,progress_no,progress_date,percentage) " +
  "VALUES ('" + workspace + "','" + condominium + "','" + work + "',5,'2026-05-10',75);",
  /percentuale del SAL non può essere inferiore/
);
expectedSqlFailure(
  "INSERT INTO public.condominium_work_progress(workspace_id,condominium_id,work_id,progress_no,progress_date,percentage) " +
  "VALUES ('" + workspace + "','" + condominium + "','" + work + "',5,'2027-01-01',90);",
  /supera la data di fine prevista/
);

expectedSqlFailure(
  "UPDATE public.condominium_work_progress SET condominium_id='55555555-5555-4555-8555-555555555555' WHERE id='" + sal1 + "';",
  /SAL non coerente con workspace e condominio del lavoro/,
);
expectedSqlFailure(
  "UPDATE public.condominium_work_progress SET workspace_id='66666666-6666-4666-8666-666666666666' WHERE id='" + sal1 + "';",
  /SAL non coerente con workspace e condominio del lavoro/,
);


expectedSqlFailure(
  "UPDATE public.condominium_works SET start_date='2026-01-11' WHERE id='" + work + "';",
  /nuova data di inizio del lavoro renderebbe precedente un SAL esistente/i,
);
expectedSqlFailure(
  "UPDATE public.condominium_works SET expected_end_date='2026-04-09' WHERE id='" + work + "';",
  /nuova data di fine prevista escluderebbe un SAL esistente/i,
);
expectedSqlFailure(
  "UPDATE public.condominium_works SET condominium_id='55555555-5555-4555-8555-555555555555' WHERE id='" + work + "';",
  /non può cambiare workspace o condominio/i,
);
expectedSqlFailure(
  "UPDATE public.condominium_works SET workspace_id='66666666-6666-4666-8666-666666666666' WHERE id='" + work + "';",
  /non può cambiare workspace o condominio/i,
);
expectedSqlFailure(
  "UPDATE public.condominium_works SET start_date='2027-01-01' WHERE id='" + work + "';",
  /data di inizio del lavoro non può essere successiva alla fine prevista/i,
);
psql("UPDATE public.condominium_works SET start_date='2026-01-05', expected_end_date='2027-01-01' WHERE id='" + work + "';");
const parentState = psql(
  "SELECT workspace_id::text || '|' || condominium_id::text || '|' || start_date::text || '|' || expected_end_date::text " +
  "FROM public.condominium_works WHERE id='" + work + "';"
);
assert.equal(parentState, workspace + "|" + condominium + "|2026-01-05|2027-01-01",
  "only valid parent work date edits may commit");

const count = Number(psql("SELECT count(*) FROM public.condominium_work_progress WHERE work_id='" + work + "';"));
assert.equal(count, 4, "rejected SAL rows must not be persisted");

// Force both parent/child lock orderings with independent PostgreSQL sessions.
// The test observes pg_stat_activity wait_event_type='Lock' before releasing the
// lock holder, so it proves the second statement actually waited on the parent row.

const childFirstWork = "88888888-8888-4888-8888-888888888881";
psql("INSERT INTO public.condominium_works(id,workspace_id,condominium_id,start_date,expected_end_date) VALUES ('" +
  childFirstWork + "','" + workspace + "','" + condominium + "','2026-01-01','2026-12-31');");

await assertSerializedInterleaving({
  firstSql: "BEGIN;" +
    "INSERT INTO public.condominium_work_progress(workspace_id,condominium_id,work_id,progress_no,progress_date,percentage) " +
    "VALUES ('" + workspace + "','" + condominium + "','" + childFirstWork + "',1,'2026-02-01',10);" +
    "SELECT 'BETHAG_CHILD_INSERT_LOCK_HELD';" +
    "SELECT pg_sleep(5);" +
    "COMMIT;",
  firstMarker: "BETHAG_CHILD_INSERT_LOCK_HELD",
  secondSql: "BEGIN;" +
    "SELECT 'BETHAG_PARENT_UPDATE_ATTEMPT';" +
    "UPDATE public.condominium_works SET start_date='2026-03-01' WHERE id='" + childFirstWork + "';" +
    "COMMIT;",
  secondMarker: "BETHAG_PARENT_UPDATE_ATTEMPT",
  blockedQueryPrefix: "UPDATE public.condominium_works SET start_date",
  secondFailurePattern: /nuova data di inizio del lavoro renderebbe precedente un SAL esistente/i,
  description: "child-insert-first parent-update race",
});
assert.equal(
  psql("SELECT start_date::text FROM public.condominium_works WHERE id='" + childFirstWork + "';"),
  "2026-01-01",
  "parent update must not move the start date past a committed SAL",
);
assert.equal(
  psql("SELECT count(*) FROM public.condominium_work_progress WHERE work_id='" + childFirstWork + "';"),
  "1",
  "the first transaction's SAL must remain committed",
);

const parentFirstWork = "99999999-9999-4999-8999-999999999991";
psql("INSERT INTO public.condominium_works(id,workspace_id,condominium_id,start_date,expected_end_date) VALUES ('" +
  parentFirstWork + "','" + workspace + "','" + condominium + "','2026-01-01','2026-12-31');");

await assertSerializedInterleaving({
  firstSql: "BEGIN;" +
    "UPDATE public.condominium_works SET start_date='2026-03-01' WHERE id='" + parentFirstWork + "';" +
    "SELECT 'BETHAG_PARENT_UPDATE_LOCK_HELD';" +
    "SELECT pg_sleep(5);" +
    "COMMIT;",
  firstMarker: "BETHAG_PARENT_UPDATE_LOCK_HELD",
  secondSql: "BEGIN;" +
    "SELECT 'BETHAG_CHILD_INSERT_ATTEMPT';" +
    "INSERT INTO public.condominium_work_progress(workspace_id,condominium_id,work_id,progress_no,progress_date,percentage) " +
    "VALUES ('" + workspace + "','" + condominium + "','" + parentFirstWork + "',1,'2026-02-01',10);" +
    "COMMIT;",
  secondMarker: "BETHAG_CHILD_INSERT_ATTEMPT",
  blockedQueryPrefix: "INSERT INTO public.condominium_work_progress",
  secondFailurePattern: /data del SAL non può essere precedente alla data di inizio del lavoro/i,
  description: "parent-update-first child-insert race",
});
assert.equal(
  psql("SELECT start_date::text FROM public.condominium_works WHERE id='" + parentFirstWork + "';"),
  "2026-03-01",
  "the parent update must remain committed",
);
assert.equal(
  psql("SELECT count(*) FROM public.condominium_work_progress WHERE work_id='" + parentFirstWork + "';"),
  "0",
  "a child SAL before the updated work start date must not be persisted",
);

console.log("PASS: child-insert-first versus parent-update inter-session race is serialized and revalidated.");
console.log("PASS: parent-update-first versus child-insert inter-session race is serialized and revalidated.");

console.log("PASS: PostgreSQL 17 serializes concurrent adjacent SAL edits on the parent work row.");
console.log("PASS: stale second edit is rejected after the first transaction commits.");
console.log("PASS: cumulative percentage, sequential numbering and work date bounds are enforced.");
console.log("PASS: rejected SAL writes leave the stored sequence unchanged.");
