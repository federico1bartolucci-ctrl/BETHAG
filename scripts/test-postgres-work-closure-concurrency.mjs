import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";

const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL is required");
const target = new URL(databaseUrl);
assert.ok(["localhost", "127.0.0.1", "::1"].includes(target.hostname), "Only disposable local PostgreSQL is allowed");
assert.equal(target.pathname, "/bethag_work_closure_concurrency_test", "Refusing any database other than the dedicated CI test database");
assert.ok(!/supabase\\.co|tctcgptrsmvgajqjgnev|jhuyhlzzydcgghrzeexn/i.test(databaseUrl), "Remote Supabase URL refused");

function psql(sql) {
  return execFileSync("psql", ["-X", "--no-psqlrc", "--dbname", databaseUrl, "-v", "ON_ERROR_STOP=1", "-A", "-t"], {
    input: sql, encoding: "utf8", env: process.env, maxBuffer: 10 * 1024 * 1024,
  }).trim();
}

function psqlAsync(sql, readyMarker = null) {
  let resolveReady;
  const ready = new Promise(resolve => { resolveReady = resolve; });
  const done = new Promise((resolve, reject) => {
    const child = spawn("psql", ["-X", "--no-psqlrc", "--dbname", databaseUrl, "-v", "ON_ERROR_STOP=1", "-A", "-t"], {
      env: process.env, stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", chunk => {
      stdout += chunk;
      if (readyMarker && stdout.includes(readyMarker)) resolveReady();
    });
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    child.on("error", error => { resolveReady(); reject(error); });
    child.on("close", code => {
      resolveReady();
      code === 0 ? resolve(stdout.trim()) : reject(new Error(`psql exited ${code}: ${stderr || stdout}`));
    });
    child.stdin.end(sql);
  });
  return { ready, done };
}

async function runConcurrent(firstSql, secondSql) {
  const first = psqlAsync(firstSql, "BETHAG_LOCK_HELD");
  await first.ready;
  const second = psqlAsync(secondSql);
  return Promise.allSettled([first.done, second.done]);
}

const migration = await readFile(
  "supabase/rebuild/proposed-forward-migrations/20261129151500_atomic_work_closure_rpc.sql",
  "utf8",
);

psql(`
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;
CREATE SCHEMA auth;
CREATE SCHEMA private;
CREATE FUNCTION auth.uid()
RETURNS uuid LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE FUNCTION private.can_manage_workspace_module(p_workspace_id uuid, p_module text)
RETURNS boolean LANGUAGE sql STABLE
AS $$ SELECT auth.uid() IS NOT NULL $$;
CREATE TABLE public.condominium_works (
  id uuid PRIMARY KEY, workspace_id uuid NOT NULL, condominium_id uuid NOT NULL,
  status text NOT NULL, start_date date, progress_percent numeric NOT NULL DEFAULT 0,
  actual_end_date date, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.condominium_work_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
  condominium_id uuid NOT NULL, work_id uuid NOT NULL REFERENCES public.condominium_works(id),
  event_type text NOT NULL, title text NOT NULL DEFAULT '', description text NOT NULL DEFAULT '',
  amount numeric NOT NULL DEFAULT 0, data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT USAGE ON SCHEMA public, auth, private TO authenticated;
GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
GRANT EXECUTE ON FUNCTION private.can_manage_workspace_module(uuid, text) TO authenticated;
GRANT SELECT, UPDATE ON public.condominium_works TO authenticated;
GRANT SELECT, INSERT ON public.condominium_work_events TO authenticated;
ALTER TABLE public.condominium_works ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.condominium_work_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY work_manager_all ON public.condominium_works
  FOR ALL TO authenticated
  USING (private.can_manage_workspace_module(workspace_id, 'attivita'))
  WITH CHECK (private.can_manage_workspace_module(workspace_id, 'attivita'));
CREATE POLICY work_event_manager_all ON public.condominium_work_events
  FOR ALL TO authenticated
  USING (private.can_manage_workspace_module(workspace_id, 'attivita'))
  WITH CHECK (private.can_manage_workspace_module(workspace_id, 'attivita'));
INSERT INTO public.condominium_works(id,workspace_id,condominium_id,status,start_date) VALUES
('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001','In corso','2026-11-01'),
('10000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001','In corso','2026-11-01'),
('10000000-0000-0000-0000-000000000003','20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001','Da programmare','2026-12-01');
`);
psql(migration);

const workspace = "20000000-0000-0000-0000-000000000001";
const condominium = "30000000-0000-0000-0000-000000000001";
const user = "50000000-0000-0000-0000-000000000001";
const workA = "10000000-0000-0000-0000-000000000001";
const workB = "10000000-0000-0000-0000-000000000002";
const requestA = "40000000-0000-0000-0000-000000000001";
const requestB = "40000000-0000-0000-0000-000000000002";
const requestShared = "40000000-0000-0000-0000-000000000003";
const endDate = "2026-11-29";

function transaction(work, request, holdLock) {
  return `BEGIN;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${user}',true);
SELECT * FROM public.close_condominium_work_with_history(
'${workspace}','${condominium}','${work}','${request}','${endDate}'
);
${holdLock ? "SELECT 'BETHAG_LOCK_HELD'; SELECT pg_sleep(1);" : ""}
COMMIT;`;
}

const competing = await runConcurrent(
  transaction(workA, requestA, true),
  transaction(workA, requestB, false),
);
assert.equal(competing[0].status, "fulfilled", "the first concurrent closure must commit");
assert.equal(competing[1].status, "rejected", "a different concurrent closure request must be rejected after the row lock is released");
assert.match(String(competing[1].reason?.message || competing[1].reason), /WORK_NOT_CLOSABLE/);
const differentRequestState = psql(`
SELECT (SELECT status FROM public.condominium_works WHERE id='${workA}')
|| '|' ||
(SELECT count(*) FROM public.condominium_work_events WHERE work_id='${workA}' AND event_type='Chiusura');
`);
assert.equal(differentRequestState, "Completato|1", "different concurrent request IDs must leave exactly one completed work and one closure event");

const sameRequest = await runConcurrent(
  transaction(workB, requestShared, true),
  transaction(workB, requestShared, false),
);
assert.equal(sameRequest[0].status, "fulfilled", "the first same-key closure must commit");
assert.equal(sameRequest[1].status, "fulfilled", "a concurrent retry with the same request ID must return idempotent success");
const eventIds = [sameRequest[0].value, sameRequest[1].value].map(output => {
  const match = output.match(/10000000-0000-0000-0000-000000000002\|([0-9a-f-]{36})/i);
  assert.ok(match, "each successful concurrent request must return its work and event IDs");
  return match[1];
});
assert.equal(eventIds[0], eventIds[1], "concurrent retries with the same request ID must return the same event ID");
assert.equal(psql(`SELECT count(*) FROM public.condominium_work_events WHERE work_id='${workB}' AND event_type='Chiusura';`), "1");

const futureWork = "10000000-0000-0000-0000-000000000003";
assert.throws(
  () => psql(`SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${user}',false);
SELECT * FROM public.close_condominium_work_with_history(
'${workspace}','${condominium}','${futureWork}','40000000-0000-0000-0000-000000000004','${endDate}'
);`),
  /WORK_CLOSURE_BEFORE_START_DATE/,
  "real PostgreSQL must reject a closure date before the recorded start date",
);
const futureState = psql(`SELECT status || '|' || COALESCE(actual_end_date::text,'NULL')
|| '|' || (SELECT count(*) FROM public.condominium_work_events WHERE work_id='${futureWork}' AND event_type='Chiusura')
FROM public.condominium_works WHERE id='${futureWork}';`);
assert.equal(futureState, "Da programmare|NULL|0", "rejected early closure must leave work and history unchanged");

console.log("PASS: closure before the recorded start date is rejected on real PostgreSQL 17.");
console.log("PASS: concurrent distinct closure requests serialize; only one can complete the work.");
console.log("PASS: concurrent retries with the same request ID return the same event without duplication.");
