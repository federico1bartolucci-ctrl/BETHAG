import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";

const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL is required");
const target = new URL(databaseUrl);
assert.ok(["localhost", "127.0.0.1", "::1"].includes(target.hostname), "Only disposable local PostgreSQL is allowed");
assert.equal(target.pathname, "/bethag_work_document_links_test", "Refusing any database other than the dedicated CI test database");
assert.ok(!/supabase\.co|tctcgptrsmvgajqjgnev|jhuyhlzzydcgghrzeexn/i.test(databaseUrl), "Remote Supabase URL refused");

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
    const inspect = () => {
      if (readyMarker && (stdout + stderr).includes(readyMarker)) resolveReady();
    };
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; inspect(); });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; inspect(); });
    child.on("error", (error) => { resolveReady(); reject(error); });
    child.on("close", (code) => {
      resolveReady();
      if (code === 0) resolve(stdout.trim());
      else reject(new Error("psql exited " + code + ": " + (stderr || stdout)));
    });
    child.stdin.end(sql);
  });
  return { ready, done };
}

function transaction(workId, expected, desired, applicationName) {
  const array = (values) => "ARRAY[" + values.join(",") + "]::bigint[]";
  return "BEGIN;\n" +
    "SET ROLE authenticated;\n" +
    "SET application_name='" + applicationName + "';\n" +
    "SELECT set_config('request.jwt.claim.sub','50000000-0000-4000-8000-000000000001',true);\n" +
    "SELECT * FROM public.replace_condominium_work_documents(" +
      "'20000000-0000-4000-8000-000000000001'::uuid," +
      "'30000000-0000-4000-8000-000000000001'::uuid," +
      "'" + workId + "'::uuid," + array(expected) + "," + array(desired) +
    ");\nCOMMIT;\n";
}

const migrationPath = "supabase/rebuild/proposed-forward-migrations/20261129190000_replace_work_document_links_atomically.sql";
const migration = await readFile(migrationPath, "utf8");
assert.ok(migration.includes("FOR UPDATE"));

const workspace = "20000000-0000-4000-8000-000000000001";
const condominium = "30000000-0000-4000-8000-000000000001";
const workA = "40000000-0000-4000-8000-000000000001";
const workB = "40000000-0000-4000-8000-000000000002";

const setup = [
  "DO $roles$",
  "BEGIN",
  "  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;",
  "  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;",
  "  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;",
  "END",
  "$roles$;",
  "CREATE SCHEMA auth;",
  "CREATE SCHEMA private;",
  "CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $function$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $function$;",
  "CREATE FUNCTION private.can_manage_workspace_module(p_workspace_id uuid, p_module text) RETURNS boolean LANGUAGE sql STABLE AS $function$ SELECT auth.uid() IS NOT NULL $function$;",
  "CREATE TABLE public.condominium_works (id uuid PRIMARY KEY, workspace_id uuid NOT NULL, condominium_id uuid NOT NULL, title text NOT NULL);",
  "CREATE TABLE public.documents (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, condominium_id uuid, legacy_id bigint, title text NOT NULL);",
  "CREATE UNIQUE INDEX documents_workspace_legacy_unique ON public.documents(workspace_id, legacy_id) WHERE legacy_id IS NOT NULL;",
  "CREATE TABLE public.condominium_work_documents (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, condominium_id uuid NOT NULL, work_id uuid NOT NULL, document_id bigint, title text NOT NULL DEFAULT '', notes text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now());",
  "CREATE UNIQUE INDEX condominium_work_documents_work_document_key ON public.condominium_work_documents(work_id, document_id);",
  "GRANT USAGE ON SCHEMA public, auth, private TO authenticated;",
  "GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;",
  "GRANT EXECUTE ON FUNCTION private.can_manage_workspace_module(uuid, text) TO authenticated;",
  "GRANT SELECT, UPDATE ON public.condominium_works TO authenticated;",
  "GRANT SELECT ON public.documents TO authenticated;",
  "GRANT SELECT, INSERT, DELETE ON public.condominium_work_documents TO authenticated;",
  "ALTER TABLE public.condominium_works ENABLE ROW LEVEL SECURITY;",
  "ALTER TABLE public.documents ENABLE ROW LEVEL SECURITY;",
  "ALTER TABLE public.condominium_work_documents ENABLE ROW LEVEL SECURITY;",
  "CREATE POLICY work_manager_all ON public.condominium_works FOR ALL TO authenticated USING (private.can_manage_workspace_module(workspace_id, 'attivita')) WITH CHECK (private.can_manage_workspace_module(workspace_id, 'attivita'));",
  "CREATE POLICY document_manager_read ON public.documents FOR SELECT TO authenticated USING (private.can_manage_workspace_module(workspace_id, 'documenti'));",
  "CREATE POLICY work_document_manager_all ON public.condominium_work_documents FOR ALL TO authenticated USING (private.can_manage_workspace_module(workspace_id, 'attivita')) WITH CHECK (private.can_manage_workspace_module(workspace_id, 'attivita'));",
  "INSERT INTO public.condominium_works(id,workspace_id,condominium_id,title) VALUES ('" + workA + "','" + workspace + "','" + condominium + "','Work A'),('" + workB + "','" + workspace + "','" + condominium + "','Work B');",
  "INSERT INTO public.documents(workspace_id,condominium_id,legacy_id,title) VALUES ('" + workspace + "','" + condominium + "',101,'Document 101'),('" + workspace + "','" + condominium + "',102,'Document 102');",
  "INSERT INTO public.condominium_work_documents(workspace_id,condominium_id,work_id,document_id,title) VALUES ('" + workspace + "','" + condominium + "','" + workA + "',101,'Document 101'),('" + workspace + "','" + condominium + "','" + workA + "',102,'Document 102'),('" + workspace + "','" + condominium + "','" + workB + "',101,'Document 101'),('" + workspace + "','" + condominium + "','" + workB + "',102,'Document 102');",
].join("\n");
psql(setup);

execFileSync("psql", ["-X", "--no-psqlrc", "--dbname", databaseUrl, "-v", "ON_ERROR_STOP=1", "-f", migrationPath], {
  encoding: "utf8",
  env: process.env,
  maxBuffer: 10 * 1024 * 1024,
});

psql([
  "CREATE FUNCTION public.test_pause_work_document_link_delete() RETURNS trigger LANGUAGE plpgsql AS $function$",
  "BEGIN",
  "  IF OLD.document_id = 102 THEN",
  "    RAISE NOTICE 'WORK_DOCUMENT_REPLACE_LOCK_HELD';",
  "    PERFORM pg_sleep(3);",
  "  END IF;",
  "  RETURN OLD;",
  "END",
  "$function$;",
  "CREATE TRIGGER pause_work_document_link_delete BEFORE DELETE ON public.condominium_work_documents FOR EACH ROW EXECUTE FUNCTION public.test_pause_work_document_link_delete();",
].join("\n"));

async function runRace(workId, expected, firstDesired, secondDesired, secondShouldConflict) {
  const first = psqlAsync(
    transaction(workId, expected, firstDesired, "work-document-link-race-first"),
    "WORK_DOCUMENT_REPLACE_LOCK_HELD",
  );
  await first.ready;
  const second = psqlAsync(
    transaction(workId, expected, secondDesired, "work-document-link-race-second"),
  );
  let secondObservedWaiting = false;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const waiting = Number(psql(
      "SELECT count(*) FROM pg_stat_activity WHERE application_name='work-document-link-race-second' AND wait_event_type='Lock'",
    ));
    if (waiting > 0) {
      secondObservedWaiting = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(secondObservedWaiting, "the second independent PostgreSQL session must be observed waiting on the parent-work row lock");
  const [firstResult, secondResult] = await Promise.allSettled([first.done, second.done]);
  assert.equal(firstResult.status, "fulfilled", "the first locked replacement must commit");
  if (secondShouldConflict) {
    assert.equal(secondResult.status, "rejected", "a stale different selection must be rejected");
    assert.match(secondResult.reason.message, /WORK_DOCUMENT_LINKS_CONCURRENT_CHANGE/);
  } else {
    assert.equal(secondResult.status, "fulfilled", "a concurrent retry of the same desired set must be idempotent");
  }
}

await runRace(workA, [101, 102], [101], [102], true);
const afterConflict = psql(
  "SELECT COALESCE(string_agg(document_id::text, ',' ORDER BY document_id),'') FROM public.condominium_work_documents WHERE work_id='" + workA + "'::uuid",
);
assert.equal(afterConflict, "101", "the stale second session must not erase the first session's committed selection");

psql(transaction(workA, [101], [102]));
const afterRetry = psql(
  "SELECT COALESCE(string_agg(document_id::text, ',' ORDER BY document_id),'') FROM public.condominium_work_documents WHERE work_id='" + workA + "'::uuid",
);
assert.equal(afterRetry, "102", "a retry with the refreshed snapshot must apply the new selection");

await runRace(workB, [101, 102], [101], [101], false);
const afterSameRequest = psql(
  "SELECT COALESCE(string_agg(document_id::text, ',' ORDER BY document_id),'') FROM public.condominium_work_documents WHERE work_id='" + workB + "'::uuid",
);
assert.equal(afterSameRequest, "101", "concurrent identical saves must converge to one exact link set");

console.log("PASS PostgreSQL 17 work-document link concurrency: stale conflicting save rejected, refreshed retry succeeds, identical concurrent save is idempotent.");
