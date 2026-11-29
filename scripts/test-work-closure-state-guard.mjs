import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { canCloseWork, closeWorkAtomically } from "../src/lib/workClosure.mjs";

assert.equal(canCloseWork("Annullato"), false);
assert.equal(canCloseWork("Completato"), false);
assert.equal(canCloseWork("In corso"), true);
assert.equal(canCloseWork("Sospeso"), true);
assert.equal(canCloseWork("unknown"), false);

// Reproduce the former client-side compensation bug: the database commits the
// status update, the HTTP response is lost, and the catch path deletes history.
let legacyWorkStatus = "In corso";
let legacyEventCount = 0;
async function legacyCompensatingClose() {
  legacyEventCount += 1;
  try {
    legacyWorkStatus = "Completato";
    throw new Error("SIMULATED_RESPONSE_LOST_AFTER_COMMIT");
  } catch (error) {
    legacyEventCount -= 1;
    throw error;
  }
}
await assert.rejects(legacyCompensatingClose(), /SIMULATED_RESPONSE_LOST_AFTER_COMMIT/);
assert.equal(legacyWorkStatus, "Completato");
assert.equal(legacyEventCount, 0, "the old compensation path loses the closure event after a committed update");

const migrationPath = new URL(
  "../supabase/rebuild/proposed-forward-migrations/20261129151500_atomic_work_closure_rpc.sql",
  import.meta.url,
);
const migration = await readFile(migrationPath, "utf8");
const db = new PGlite();

await db.exec(`
  CREATE ROLE authenticated NOLOGIN;
  CREATE ROLE anon NOLOGIN;
  CREATE ROLE service_role NOLOGIN;

  CREATE SCHEMA auth;
  CREATE SCHEMA private;

  CREATE FUNCTION auth.uid()
  RETURNS uuid
  LANGUAGE sql
  STABLE
  AS $$
    SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;

  CREATE FUNCTION private.can_manage_workspace_module(p_workspace_id uuid, p_module text)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  AS $$
    SELECT auth.uid() IS NOT NULL
  $$;

  CREATE TABLE public.condominium_works (
    id uuid PRIMARY KEY,
    workspace_id uuid NOT NULL,
    condominium_id uuid NOT NULL,
    status text NOT NULL,
    start_date date,
    progress_percent numeric NOT NULL DEFAULT 0,
    actual_end_date date,
    updated_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE public.condominium_work_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL,
    condominium_id uuid NOT NULL,
    work_id uuid NOT NULL REFERENCES public.condominium_works(id),
    event_type text NOT NULL,
    title text NOT NULL DEFAULT '',
    description text NOT NULL DEFAULT '',
    amount numeric NOT NULL DEFAULT 0,
    data jsonb NOT NULL DEFAULT '{}'::jsonb,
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

  INSERT INTO public.condominium_works(id, workspace_id, condominium_id, status, start_date)
  VALUES
    ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', 'In corso', '2026-11-01'),
    ('10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', 'In corso', '2026-11-01'),
    ('10000000-0000-0000-0000-000000000003', '20000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', 'Da programmare', '2026-12-01'),
    ('10000000-0000-0000-0000-000000000004', '20000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', 'In corso', NULL);
`);

const legacyMigration = migration
  .replace("  v_start_date date;\n", "")
  .replace(
    "  SELECT w.id, w.status, w.start_date\n    INTO v_work_id, v_status, v_start_date",
    "  SELECT w.id, w.status\n    INTO v_work_id, v_status",
  )
  .replace(
    "  IF v_start_date IS NOT NULL AND p_actual_end_date < v_start_date THEN\n    RAISE EXCEPTION 'WORK_CLOSURE_BEFORE_START_DATE';\n  END IF;\n\n",
    "",
  );
assert.notEqual(legacyMigration, migration, "the baseline RPC must omit the new start-date guard");
assert.ok(!legacyMigration.includes("v_start_date"), "the legacy RPC must not select the recorded start date");
assert.ok(!legacyMigration.includes("WORK_CLOSURE_BEFORE_START_DATE"), "the legacy RPC must not enforce the new date guard");
await db.exec(legacyMigration);

const privilege = await db.query(`
  SELECT
    has_function_privilege(
      'authenticated',
      'public.close_condominium_work_with_history(uuid,uuid,uuid,uuid,date)',
      'EXECUTE'
    ) AS authenticated_can_execute,
    has_function_privilege(
      'anon',
      'public.close_condominium_work_with_history(uuid,uuid,uuid,uuid,date)',
      'EXECUTE'
    ) AS anon_can_execute,
    p.prosecdef AS security_definer
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'close_condominium_work_with_history'
`);
assert.equal(privilege.rows[0].authenticated_can_execute, true);
assert.equal(privilege.rows[0].anon_can_execute, false);
assert.equal(privilege.rows[0].security_definer, false, "the RPC must remain SECURITY INVOKER");

await db.exec("SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '', false)");
const args = {
  p_workspace_id: "20000000-0000-0000-0000-000000000001",
  p_condominium_id: "30000000-0000-0000-0000-000000000001",
  p_work_id: "10000000-0000-0000-0000-000000000001",
  p_closure_request_id: "40000000-0000-0000-0000-000000000001",
  p_actual_end_date: "2026-11-29",
};
const callRpc = async values => {
  const { rows } = await db.query(
    `SELECT * FROM public.close_condominium_work_with_history($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::date)`,
    [
      values.p_workspace_id,
      values.p_condominium_id,
      values.p_work_id,
      values.p_closure_request_id,
      values.p_actual_end_date,
    ],
  );
  return { data: rows, error: null };
};

await assert.rejects(
  callRpc(args),
  error => error.message.includes("AUTH_REQUIRED"),
  "the RPC must reject an authenticated database role without an Auth user",
);

await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [
  "50000000-0000-0000-0000-000000000001",
]);

const invoke = values => callRpc(values);
const helperArgs = {
  workspaceId: args.p_workspace_id,
  condominiumId: args.p_condominium_id,
  workId: args.p_work_id,
  closureRequestId: args.p_closure_request_id,
  actualEndDate: args.p_actual_end_date,
};
const flakyInvoke = async values => {
  await invoke(values);
  throw new Error("SIMULATED_RESPONSE_LOST_AFTER_COMMIT");
};

await assert.rejects(
  closeWorkAtomically({ ...helperArgs, invoke: flakyInvoke }),
  error => error.message === "SIMULATED_RESPONSE_LOST_AFTER_COMMIT",
);

const recovered = await closeWorkAtomically({ ...helperArgs, invoke });
assert.equal(recovered.work_id, args.p_work_id);
assert.match(recovered.event_id, /^[0-9a-f-]{36}$/i);

const retry = await closeWorkAtomically({ ...helperArgs, invoke });
assert.equal(retry.event_id, recovered.event_id, "retry with the same request ID must return the original event");

const completed = await db.query(
  "SELECT status, progress_percent, actual_end_date FROM public.condominium_works WHERE id = $1",
  [args.p_work_id],
);
const events = await db.query(
  "SELECT id, data->>'closure_request_id' AS request_id FROM public.condominium_work_events WHERE work_id = $1 AND event_type = 'Chiusura'",
  [args.p_work_id],
);
assert.equal(completed.rows[0].status, "Completato");
assert.equal(Number(completed.rows[0].progress_percent), 100);
assert.equal(new Date(completed.rows[0].actual_end_date).toISOString().slice(0, 10), "2026-11-29");
assert.equal(events.rows.length, 1);
assert.equal(events.rows[0].id, recovered.event_id);
assert.equal(events.rows[0].request_id, args.p_closure_request_id);

const futureWorkId = "10000000-0000-0000-0000-000000000003";
const legacyFuture = await invoke({
  ...args,
  p_work_id: futureWorkId,
  p_closure_request_id: "40000000-0000-0000-0000-000000000005",
});
assert.equal(legacyFuture.data?.[0]?.work_id, futureWorkId);
const legacyFutureState = await db.query(
  "SELECT status, actual_end_date FROM public.condominium_works WHERE id = $1",
  [futureWorkId],
);
const legacyFutureEvents = await db.query(
  "SELECT id FROM public.condominium_work_events WHERE work_id = $1 AND event_type = 'Chiusura'",
  [futureWorkId],
);
assert.equal(legacyFutureState.rows[0].status, "Completato",
  "the legacy RPC must reproduce the invalid completion before the recorded start date");
assert.equal(new Date(legacyFutureState.rows[0].actual_end_date).toISOString().slice(0, 10), "2026-11-29");
assert.equal(legacyFutureEvents.rows.length, 1);
console.log("PASS baseline reproduction: legacy closure RPC accepted a completion date before the recorded start date.");

await db.exec("RESET ROLE");
await db.query("DELETE FROM public.condominium_work_events WHERE work_id = $1", [futureWorkId]);
await db.query(
  "UPDATE public.condominium_works SET status = 'Da programmare', progress_percent = 0, actual_end_date = NULL WHERE id = $1",
  [futureWorkId],
);
await db.exec(migration);
await db.exec("SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '50000000-0000-0000-0000-000000000001', false)");

await assert.rejects(
  invoke({
    ...args,
    p_work_id: futureWorkId,
    p_closure_request_id: "40000000-0000-0000-0000-000000000003",
  }),
  error => error.message.includes("WORK_CLOSURE_BEFORE_START_DATE"),
  "the database must reject closure dates earlier than the recorded work start date",
);
const futureWork = await db.query(
  "SELECT status, actual_end_date FROM public.condominium_works WHERE id = $1",
  [futureWorkId],
);
const futureEvents = await db.query(
  "SELECT id FROM public.condominium_work_events WHERE work_id = $1 AND event_type = 'Chiusura'",
  [futureWorkId],
);
assert.equal(futureWork.rows[0].status, "Da programmare");
assert.equal(futureWork.rows[0].actual_end_date, null);
assert.equal(futureEvents.rows.length, 0, "a rejected early closure must not create history");

const undatedWork = await invoke({
  ...args,
  p_work_id: "10000000-0000-0000-0000-000000000004",
  p_closure_request_id: "40000000-0000-0000-0000-000000000004",
});
assert.equal(undatedWork.data?.[0]?.work_id, "10000000-0000-0000-0000-000000000004",
  "legacy work rows with no start date remain closable");

await assert.rejects(
  invoke({ ...args, p_closure_request_id: "40000000-0000-0000-0000-000000000099" }),
  error => error.message.includes("WORK_NOT_CLOSABLE"),
  "a different request after completion must not create a second closure event",
);

await assert.rejects(
  invoke({ ...args, p_workspace_id: "20000000-0000-0000-0000-000000000099" }),
  error => error.message.includes("WORK_NOT_FOUND"),
  "workspace/condominium scoping must be enforced by the locked row lookup",
);

await db.exec("RESET ROLE");
await db.exec(`
  CREATE FUNCTION public.reject_test_work_closure_event()
  RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF NEW.work_id = '10000000-0000-0000-0000-000000000002'::uuid THEN
      RAISE EXCEPTION 'SIMULATED_EVENT_INSERT_FAILURE';
    END IF;
    RETURN NEW;
  END;
  $$;
  CREATE TRIGGER reject_test_work_closure_event
    BEFORE INSERT ON public.condominium_work_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_test_work_closure_event();
`);
await db.exec("SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '50000000-0000-0000-0000-000000000001', false)");

await assert.rejects(
  invoke({
    ...args,
    p_work_id: "10000000-0000-0000-0000-000000000002",
    p_closure_request_id: "40000000-0000-0000-0000-000000000002",
  }),
  error => error.message.includes("SIMULATED_EVENT_INSERT_FAILURE"),
);

const rolledBack = await db.query(
  "SELECT status, progress_percent, actual_end_date FROM public.condominium_works WHERE id = $1",
  ["10000000-0000-0000-0000-000000000002"],
);
const rollbackEvents = await db.query(
  "SELECT id FROM public.condominium_work_events WHERE work_id = $1 AND event_type = 'Chiusura'",
  ["10000000-0000-0000-0000-000000000002"],
);
assert.equal(rolledBack.rows[0].status, "In corso", "event failure must roll back the work status update");
assert.equal(Number(rolledBack.rows[0].progress_percent), 0);
assert.equal(rollbackEvents.rows.length, 0);

await db.exec("RESET ROLE");
await db.exec("SET ROLE anon");
await assert.rejects(
  db.query(
    "SELECT * FROM public.close_condominium_work_with_history($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::date)",
    [
      args.p_workspace_id,
      args.p_condominium_id,
      args.p_work_id,
      args.p_closure_request_id,
      args.p_actual_end_date,
    ],
  ),
  /permission denied/i,
);
await db.exec("RESET ROLE");
await db.close();

const source = await readFile(new URL("../src/RegisterPage.tsx", import.meta.url), "utf8");
assert.ok(source.includes('import { canCloseWork, closeWorkAtomically } from "./lib/workClosure.mjs";'));
assert.ok(source.includes('supabase.rpc("close_condominium_work_with_history"'));
const closeStart = source.indexOf("async function closeWork(");
const closeEnd = source.indexOf("async function saveWork(", closeStart);
assert.ok(closeStart >= 0 && closeEnd > closeStart, "active closeWork handler must exist");
const closeHandler = source.slice(closeStart, closeEnd);
assert.ok(closeHandler.includes("if(w.start_date&&actualEndDate<w.start_date)"),
  "the Register must block closure before the recorded start date");
assert.ok(closeHandler.includes("actualEndDate,"),
  "the validated actual end date must be the date sent to the RPC");
assert.ok(closeHandler.includes('code.includes("WORK_CLOSURE_BEFORE_START_DATE")'),
  "a database date-guard rejection must be shown as a definitive validation error");
assert.ok(closeHandler.includes("delete pendingWorkClosureRequestIds.current"),
  "a definitive date-guard rejection must clear the pending request key");
assert.ok(source.includes("pendingWorkClosureRequestIds=useRef<Record<string,string>>({})"), "the UI must retain an uncertain closure request ID for a retry");
assert.ok(source.includes("pendingWorkClosureRequestIds.current[requestKey]||crypto.randomUUID()"), "a retry must reuse the original closure request ID");
assert.ok(source.includes("delete pendingWorkClosureRequestIds.current[requestKey]"), "a confirmed closure must clear its pending request ID");
assert.ok(!source.includes("closeWorkWithHistory("));

const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.ok(packageJson.scripts.test.includes("test-register-activity-legacy-id.mjs"));
const activityTest = await readFile(new URL("./test-register-activity-legacy-id.mjs", import.meta.url), "utf8");
assert.ok(activityTest.includes('await import("./test-work-closure-state-guard.mjs");'));

assert.ok(migration.includes("FOR UPDATE"));
assert.ok(migration.includes("condominium_work_events_closure_request_unique"));
assert.ok(!migrationPath.pathname.includes("/supabase/migrations/"));

console.log("PASS corrected guard: closure before the recorded start date is rejected; legacy NULL start dates remain compatible.");
console.log("PASS: closure status and history event are committed or rolled back in one invoker RPC transaction.");
console.log("PASS: a lost RPC response can be retried with the same request ID without duplicating the closure event.");
console.log("PASS: a different request after completion is rejected without adding a second closure event.");
console.log("PASS: workspace/condominium scope, Auth requirement and authenticated-only EXECUTE privileges are enforced.");
console.log("PASS: event insert failure rolls back the work status change.");
console.log("PASS: atomic closure helper and PostgreSQL regression are wired into npm test.");
