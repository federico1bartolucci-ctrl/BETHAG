import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const baselineFunctions = await readFile(
  "supabase/migrations/20261017000003_bethag_baseline_functions.sql",
  "utf8",
);
const baselineSecurity = await readFile(
  "supabase/migrations/20261017000004_bethag_baseline_security.sql",
  "utf8",
);
const migration = await readFile(
  "supabase/rebuild/proposed-forward-migrations/20261202125000_validate_ledger_condominium_workspace_scope.sql",
  "utf8",
);

function extractFunction(source, signature) {
  const start = source.indexOf("CREATE OR REPLACE FUNCTION " + signature + "(");
  assert.notEqual(start, -1, "Missing baseline function: " + signature);
  const marker = "AS $function$";
  const bodyStart = source.indexOf(marker, start);
  assert.notEqual(bodyStart, -1, "Function body not found: " + signature);
  const bodyEnd = source.indexOf("$function$", bodyStart + marker.length);
  assert.notEqual(bodyEnd, -1, "Function body not closed: " + signature);
  return source.slice(start, bodyEnd + "$function$".length).trimEnd() + ";";
}

const ledgerScopeFunction = extractFunction(
  baselineFunctions,
  "public.validate_condominium_ledger_scope",
);
assert.match(
  baselineSecurity,
  /CREATE TRIGGER trg_validate_ledger_scope BEFORE INSERT OR UPDATE ON "public"\."condominium_ledger_entries" FOR EACH ROW EXECUTE FUNCTION validate_condominium_ledger_scope\(\);/,
  "the baseline must attach its ledger-specific reference validator",
);
assert.doesNotMatch(
  baselineSecurity,
  /CREATE TRIGGER [^\n]*ON "public"\."condominium_ledger_entries"[^\n]*validate_workspace_condominium_scope/,
  "the baseline must not already have a base workspace/condominium trigger",
);
assert.doesNotMatch(ledgerScopeFunction, /SECURITY DEFINER/);
assert.match(migration, /SECURITY DEFINER/);
assert.match(migration, /SET search_path TO ''/);
assert.match(migration, /from public\.condominiums/i);
assert.match(migration, /v_ws is distinct from new\.workspace_id/i);
assert.match(migration, /REVOKE ALL ON FUNCTION public\.validate_condominium_ledger_scope\(\) FROM PUBLIC, anon, authenticated/);
assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.validate_condominium_ledger_scope\(\) TO service_role/);

const db = new PGlite();
const workspaceA = "10000000-0000-4000-8000-000000000001";
const workspaceB = "10000000-0000-4000-8000-000000000002";
const condominiumA = "20000000-0000-4000-8000-000000000001";
const condominiumB = "20000000-0000-4000-8000-000000000002";
const baselineRow = "30000000-0000-4000-8000-000000000001";
const validRow = "30000000-0000-4000-8000-000000000002";

async function asRole(role, workspaces, callback) {
  await db.exec("RESET ROLE;");
  await db.query(
    "SELECT set_config('app.allowed_workspace_ids', $1, false)",
    [workspaces.join(",")],
  );
  await db.exec("SET ROLE " + role + ";");
  try {
    return await callback();
  } finally {
    await db.exec("RESET ROLE;");
  }
}

async function insertLedger(id, workspaceId, condominiumId) {
  return db.query(
    "INSERT INTO public.condominium_ledger_entries(id, workspace_id, condominium_id, direction, entry_date, amount) VALUES ($1, $2, $3, 'Uscita', DATE '2026-12-02', 10.00) RETURNING id",
    [id, workspaceId, condominiumId],
  );
}

try {
  await db.exec([
    "CREATE ROLE anon NOLOGIN;",
    "CREATE ROLE authenticated NOLOGIN;",
    "CREATE ROLE accounting_only NOLOGIN;",
    "CREATE ROLE service_role NOLOGIN;",
    "CREATE SCHEMA private;",
    "CREATE TABLE public.workspaces(id uuid PRIMARY KEY);",
    "CREATE TABLE public.condominiums(id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES public.workspaces(id), archived_at timestamptz);",
    "CREATE TABLE public.condominium_fiscal_years(id uuid PRIMARY KEY, workspace_id uuid NOT NULL, condominium_id uuid NOT NULL);",
    "CREATE TABLE public.condominium_units(id uuid PRIMARY KEY, workspace_id uuid NOT NULL, condominium_id uuid NOT NULL);",
    "CREATE TABLE public.condominium_members(id uuid PRIMARY KEY, condominium_id uuid NOT NULL);",
    "CREATE TABLE public.suppliers(id uuid PRIMARY KEY, workspace_id uuid NOT NULL, condominium_id uuid);",
    "CREATE TABLE public.documents(id uuid PRIMARY KEY, workspace_id uuid NOT NULL, condominium_id uuid);",
    "CREATE TABLE public.condominium_funds(id uuid PRIMARY KEY, workspace_id uuid NOT NULL, condominium_id uuid NOT NULL);",
    "CREATE TABLE public.condominium_ledger_entries(id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES public.workspaces(id), condominium_id uuid NOT NULL REFERENCES public.condominiums(id), fiscal_year_id uuid, unit_id uuid, member_id uuid, supplier_id uuid, document_id uuid, fund_id uuid, direction text NOT NULL, entry_date date NOT NULL, amount numeric(14,2) NOT NULL);",
    "CREATE FUNCTION private.can_manage_workspace_module(p_workspace_id uuid, p_module text) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT p_workspace_id::text = ANY(string_to_array(current_setting(''app.allowed_workspace_ids'', true), '',''))';",
    "GRANT USAGE ON SCHEMA public, private TO authenticated, accounting_only;",
    "GRANT EXECUTE ON FUNCTION private.can_manage_workspace_module(uuid, text) TO authenticated, accounting_only;",
    "GRANT SELECT ON public.condominiums TO authenticated;",
    "GRANT SELECT, INSERT, UPDATE ON public.condominium_ledger_entries TO authenticated, accounting_only;",
    "ALTER TABLE public.condominiums ENABLE ROW LEVEL SECURITY;",
    "ALTER TABLE public.condominium_ledger_entries ENABLE ROW LEVEL SECURITY;",
    "CREATE POLICY condominium_read_scope ON public.condominiums FOR SELECT TO authenticated USING (private.can_manage_workspace_module(workspace_id, 'condomini'));",
    "CREATE POLICY ledger_insert_scope ON public.condominium_ledger_entries FOR INSERT TO authenticated, accounting_only WITH CHECK (private.can_manage_workspace_module(workspace_id, 'contabilita'));",
    "CREATE POLICY ledger_read_scope ON public.condominium_ledger_entries FOR SELECT TO authenticated, accounting_only USING (private.can_manage_workspace_module(workspace_id, 'contabilita'));",
    "CREATE POLICY ledger_update_scope ON public.condominium_ledger_entries FOR UPDATE TO authenticated, accounting_only USING (private.can_manage_workspace_module(workspace_id, 'contabilita')) WITH CHECK (private.can_manage_workspace_module(workspace_id, 'contabilita'));",
    "INSERT INTO public.workspaces(id) VALUES ('" + workspaceA + "'), ('" + workspaceB + "');",
    "INSERT INTO public.condominiums(id, workspace_id) VALUES ('" + condominiumA + "', '" + workspaceA + "'), ('" + condominiumB + "', '" + workspaceB + "');",
  ].join("\n"));

  await db.exec(ledgerScopeFunction);
  await db.exec(
    "CREATE TRIGGER trg_validate_ledger_scope BEFORE INSERT OR UPDATE ON public.condominium_ledger_entries FOR EACH ROW EXECUTE FUNCTION public.validate_condominium_ledger_scope();",
  );

  // Reproduce the baseline defect: an accounting manager may write in workspace A
  // while supplying a condominium owned by workspace B. All optional references
  // are NULL, so the baseline ledger-specific trigger never checks that pair.
  const baseline = await asRole("authenticated", [workspaceA], () =>
    insertLedger(baselineRow, workspaceA, condominiumB),
  );
  assert.equal(baseline.rows[0].id, baselineRow);
  assert.equal(
    (await db.query("SELECT count(*)::int AS n FROM public.condominium_ledger_entries")).rows[0].n,
    1,
    "baseline must reproduce the cross-workspace ledger row",
  );
  console.log("PASS baseline defect reproduced: workspace A ledger row accepted with workspace B condominium and no optional references.");

  await db.query("DELETE FROM public.condominium_ledger_entries WHERE id = $1", [baselineRow]);
  await db.exec(migration);

  const accountingOnlyCondominiumRead = await db.query(
    "SELECT has_table_privilege('accounting_only', 'public.condominiums', 'SELECT') AS allowed",
  );
  assert.equal(accountingOnlyCondominiumRead.rows[0].allowed, false,
    "accounting-only collaborator fixture must not have condominium SELECT privilege");
  const authenticatedFunctionExecute = await db.query(
    "SELECT has_function_privilege('authenticated', 'public.validate_condominium_ledger_scope()', 'EXECUTE') AS allowed",
  );
  assert.equal(authenticatedFunctionExecute.rows[0].allowed, false,
    "trigger function must not become directly executable by authenticated");
  const serviceFunctionExecute = await db.query(
    "SELECT has_function_privilege('service_role', 'public.validate_condominium_ledger_scope()', 'EXECUTE') AS allowed",
  );
  assert.equal(serviceFunctionExecute.rows[0].allowed, true,
    "service_role must retain the baseline trigger-function grant");

  // SECURITY DEFINER reads the authoritative condominium/workspace pair even when
  // the caller cannot SELECT the condominium row through RLS.
  await assert.rejects(
    () => asRole("authenticated", [workspaceA], () =>
      insertLedger(baselineRow, workspaceA, condominiumB),
    ),
    /Record e condominio devono appartenere allo stesso workspace/,
    "a hidden foreign-workspace condominium must be rejected",
  );
  await assert.rejects(
    () => asRole("authenticated", [workspaceA, workspaceB], () =>
      insertLedger(baselineRow, workspaceA, condominiumB),
    ),
    /Record e condominio devono appartenere allo stesso workspace/,
    "a visible but mismatched condominium must be rejected",
  );

  // An accounting-only collaborator has ledger permission but no SELECT on the
  // condominiums table. A valid same-workspace ledger write must still succeed.
  const valid = await asRole("accounting_only", [workspaceA], () =>
    insertLedger(validRow, workspaceA, condominiumA),
  );
  assert.equal(valid.rows[0].id, validRow,
    "valid same-workspace ledger insert must work without condominium SELECT access");

  await assert.rejects(
    () => asRole("accounting_only", [workspaceA], () =>
      insertLedger(baselineRow, workspaceA, condominiumB),
    ),
    /Record e condominio devono appartenere allo stesso workspace/,
    "accounting-only collaborator must not be able to cross-link another workspace condominium",
  );
  await assert.rejects(
    () => asRole("accounting_only", [workspaceA], () =>
      db.query(
        "UPDATE public.condominium_ledger_entries SET condominium_id = $1 WHERE id = $2",
        [condominiumB, validRow],
      ),
    ),
    /Record e condominio devono appartenere allo stesso workspace/,
    "an update must not move an existing ledger row across condominium workspaces",
  );

  const finalRows = await db.query(
    "SELECT id, workspace_id, condominium_id FROM public.condominium_ledger_entries ORDER BY id",
  );
  assert.deepEqual(finalRows.rows, [{
    id: validRow,
    workspace_id: workspaceA,
    condominium_id: condominiumA,
  }], "rejected cross-workspace writes must leave no extra ledger rows");

  console.log("PASS forward migration rejects cross-workspace ledger INSERT and UPDATE.");
  console.log("PASS accounting-only collaborator can write a valid ledger row without condominium SELECT access.");
} finally {
  await db.close();
}
