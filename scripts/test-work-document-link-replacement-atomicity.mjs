import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { replaceWorkDocumentLinksAtomically } from "../src/lib/workDocumentLinks.mjs";

const migrationPath = new URL(
  "../supabase/rebuild/proposed-forward-migrations/20261129190000_replace_work_document_links_atomically.sql",
  import.meta.url,
);
const migration = await readFile(migrationPath, "utf8");
const source = await readFile(new URL("../src/RegisterPage.tsx", import.meta.url), "utf8");
const helper = await readFile(new URL("../src/lib/workDocumentLinks.mjs", import.meta.url), "utf8");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));

const workspace = "10000000-0000-4000-8000-000000000001";
const condominium = "20000000-0000-4000-8000-000000000001";
const work = "30000000-0000-4000-8000-000000000001";
const otherWorkspace = "10000000-0000-4000-8000-000000000002";
const otherCondominium = "20000000-0000-4000-8000-000000000002";
const user = "40000000-0000-4000-8000-000000000001";
const db = new PGlite();

function arraySql(values) {
  return values === null ? "NULL::bigint[]" : "ARRAY[" + values.join(",") + "]::bigint[]";
}

function callSql(options) {
  const workspaceId = options.workspaceId || workspace;
  const condominiumId = options.condominiumId || condominium;
  const workId = options.workId || work;
  return "SELECT * FROM public.replace_condominium_work_documents(" +
    "'" + workspaceId + "'::uuid," +
    "'" + condominiumId + "'::uuid," +
    "'" + workId + "'::uuid," +
    arraySql(options.expected) + "," +
    arraySql(options.desired) + ")";
}

async function asAuthenticated(sql, subject = user) {
  await db.exec("SET ROLE authenticated");
  try {
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [subject]);
    return await db.query(sql);
  } finally {
    await db.exec("RESET ROLE");
  }
}

async function linkedIds(workId = work) {
  const result = await db.query(
    "SELECT document_id FROM public.condominium_work_documents WHERE work_id=$1 ORDER BY document_id",
    [workId],
  );
  return result.rows.map((row) => Number(row.document_id));
}

{
  let received;
  const result = await replaceWorkDocumentLinksAtomically({
    invoke: async (args) => {
      received = args;
      return { data: [{ work_id: work, linked_count: 2, changed: true }], error: null };
    },
    workspaceId: workspace,
    condominiumId: condominium,
    workId: work,
    expectedDocumentIds: [102, 101, 101],
    desiredDocumentIds: [103, 102],
  });
  assert.deepEqual(received.p_expected_document_ids, [101, 102]);
  assert.deepEqual(received.p_document_ids, [102, 103]);
  assert.deepEqual(result, { workId: work, linkedCount: 2, changed: true });
  await assert.rejects(
    () => replaceWorkDocumentLinksAtomically({
      invoke: async () => ({ data: null, error: null }),
      workspaceId: workspace,
      condominiumId: condominium,
      workId: work,
      expectedDocumentIds: [],
      desiredDocumentIds: [],
    }),
    /WORK_DOCUMENT_LINKS_RESPONSE_UNCONFIRMED/,
  );
  const rpcError = new Error("rpc transport rejected");
  await assert.rejects(
    () => replaceWorkDocumentLinksAtomically({
      invoke: async () => ({ data: null, error: rpcError }),
      workspaceId: workspace,
      condominiumId: condominium,
      workId: work,
      expectedDocumentIds: [],
      desiredDocumentIds: [],
    }),
    rpcError,
  );
}

try {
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
    "INSERT INTO public.condominium_works(id,workspace_id,condominium_id,title) VALUES ('" + work + "','" + workspace + "','" + condominium + "','Intervento principale'),('30000000-0000-4000-8000-000000000002','" + otherWorkspace + "','" + condominium + "','Altro workspace');",
    "INSERT INTO public.documents(workspace_id,condominium_id,legacy_id,title) VALUES ('" + workspace + "','" + condominium + "',101,'Documento 101'),('" + workspace + "','" + condominium + "',102,'Documento 102'),('" + workspace + "','" + condominium + "',103,'Documento 103'),('" + otherWorkspace + "','" + condominium + "',104,'Other workspace document'),('" + workspace + "','" + otherCondominium + "',105,'Other condominium document');",
    "INSERT INTO public.condominium_work_documents(workspace_id,condominium_id,work_id,document_id,title,notes) VALUES ('" + workspace + "','" + condominium + "','" + work + "',101,'Documento 101',''),('" + workspace + "','" + condominium + "','" + work + "',102,'Documento 102','keep-note');",
  ].join("\n");
  await db.exec(setup);
  await db.exec(migration);

  const functionSecurity = await db.query(
    "SELECT prosecdef FROM pg_proc WHERE oid='public.replace_condominium_work_documents(uuid,uuid,uuid,bigint[],bigint[])'::regprocedure",
  );
  assert.equal(functionSecurity.rows[0].prosecdef, false, "RPC must remain SECURITY INVOKER");

  const privileges = await db.query(
    "SELECT has_function_privilege('anon', 'public.replace_condominium_work_documents(uuid,uuid,uuid,bigint[],bigint[])', 'EXECUTE') AS anon_execute, has_function_privilege('authenticated', 'public.replace_condominium_work_documents(uuid,uuid,uuid,bigint[],bigint[])', 'EXECUTE') AS authenticated_execute",
  );
  assert.equal(privileges.rows[0].anon_execute, false);
  assert.equal(privileges.rows[0].authenticated_execute, true);

  // Reproduce the old stale-snapshot race: both sessions read [101,102].
  // A deletes 102 and B deletes 101; the final set becomes empty.
  const legacy = new Set([101, 102]);
  [102].forEach((id) => legacy.delete(id));
  [101].forEach((id) => legacy.delete(id));
  assert.deepEqual([...legacy], [], "the previous read/diff/write sequence can lose both administrators' selections");
  console.log("PASS baseline reproduction: two stale Register snapshots can delete each other's selected work-document links.");

  const first = await asAuthenticated(callSql({ expected: [101, 102], desired: [102, 103] }));
  assert.equal(first.rows.length, 1);
  assert.equal(first.rows[0].work_id, work);
  assert.equal(Number(first.rows[0].linked_count), 2);
  assert.equal(first.rows[0].changed, true);
  assert.deepEqual(await linkedIds(), [102, 103]);
  const preserved = await db.query(
    "SELECT title, notes FROM public.condominium_work_documents WHERE work_id=$1 AND document_id=102",
    [work],
  );
  assert.deepEqual(preserved.rows[0], { title: "Documento 102", notes: "keep-note" }, "unchanged link metadata must not be deleted and recreated");

  // A retry after a lost response is idempotent even with the old snapshot.
  const retry = await asAuthenticated(callSql({ expected: [101, 102], desired: [102, 103] }));
  assert.equal(retry.rows[0].changed, false);
  assert.deepEqual(await linkedIds(), [102, 103]);
  for (const invalidDocumentId of [104, 105, 999]) {
    await assert.rejects(
      () => asAuthenticated(callSql({ expected: [102, 103], desired: [102, invalidDocumentId] })),
      /WORK_DOCUMENT_LINKS_DOCUMENT_SCOPE_INVALID/,
      "a missing document or one from another workspace/condominium must not be linked",
    );
    assert.deepEqual(await linkedIds(), [102, 103], "invalid document scope must preserve the current link set");
  }

  await assert.rejects(
    () => asAuthenticated(callSql({ expected: [101, 102], desired: [101] })),
    /WORK_DOCUMENT_LINKS_CONCURRENT_CHANGE/,
  );
  assert.deepEqual(await linkedIds(), [102, 103]);

  for (const options of [
    { expected: [102, 103], desired: [102, 0] },
    { expected: [102, 103], desired: [102, 102] },
    { expected: [102, 103], desired: null },
  ]) {
    await assert.rejects(
      () => asAuthenticated(callSql(options)),
      /WORK_DOCUMENT_LINKS_(ARGUMENTS_REQUIRED|INVALID_ID|DUPLICATE_ID)/,
    );
    assert.deepEqual(await linkedIds(), [102, 103]);
  }

  await assert.rejects(
    () => asAuthenticated(callSql({ workspaceId: otherWorkspace, expected: [102, 103], desired: [] })),
    /WORK_NOT_FOUND/,
  );
  assert.deepEqual(await linkedIds(), [102, 103]);

  const empty = await asAuthenticated(callSql({ expected: [102, 103], desired: [] }));
  assert.equal(Number(empty.rows[0].linked_count), 0);
  assert.equal(empty.rows[0].changed, true);
  assert.deepEqual(await linkedIds(), []);

  // A failed insert must roll the preceding DELETE back in the same transaction.
  await db.query(
    "INSERT INTO public.condominium_work_documents(workspace_id,condominium_id,work_id,document_id,title) VALUES($1,$2,$3,101,'Documento 101'),($1,$2,$3,102,'Documento 102')",
    [workspace, condominium, work],
  );
  await db.exec([
    "CREATE FUNCTION public.reject_document_103() RETURNS trigger LANGUAGE plpgsql AS $function$",
    "BEGIN",
    "  IF NEW.document_id = 103 THEN RAISE EXCEPTION 'forced document-link insert failure'; END IF;",
    "  RETURN NEW;",
    "END",
    "$function$;",
    "CREATE TRIGGER reject_document_103 BEFORE INSERT ON public.condominium_work_documents FOR EACH ROW EXECUTE FUNCTION public.reject_document_103();",
  ].join("\n"));
  await assert.rejects(
    () => asAuthenticated(callSql({ expected: [101, 102], desired: [102, 103] })),
    /forced document-link insert failure/,
  );
  assert.deepEqual(await linkedIds(), [101, 102], "a failed replacement must preserve the entire prior set");
  await db.exec("DROP TRIGGER reject_document_103 ON public.condominium_work_documents;");

  await assert.rejects(
    () => asAuthenticated(callSql({ expected: [101, 102], desired: [] }), ""),
    /AUTH_REQUIRED/,
  );
  assert.deepEqual(await linkedIds(), [101, 102]);

  assert.ok(migrationPath.pathname.includes("/proposed-forward-migrations/"));
  assert.ok(!migrationPath.pathname.includes("/supabase/migrations/"));
  assert.ok(migration.includes("FOR UPDATE"));
  assert.ok(migration.includes("IS DISTINCT FROM"));
  assert.ok(migration.includes("SECURITY INVOKER"));
  assert.ok(helper.includes("replaceWorkDocumentLinksAtomically"));
  assert.ok(source.includes("replaceWorkDocumentLinksAtomically"));
  assert.ok(source.includes('supabase.rpc("replace_condominium_work_documents"'));
  assert.ok(source.includes("expectedDocumentIds:documentLinkSnapshot"));
  assert.match(source, /mapWorkDocumentLinkIds\(data\)/);
  assert.ok(source.includes("documentLinkSnapshot"));
  assert.ok(source.includes("setDocumentLinkSnapshot(ids)"));
  assert.ok(!source.includes("reconcileWorkDocumentLinks({"));
  assert.equal(packageJson.scripts.test.split("test-work-document-link-replacement-atomicity.mjs").length - 1, 1);

  console.log("PASS atomic replacement: expected-snapshot conflict, idempotent retry, authenticated RLS grants, empty set and rollback on insert failure.");
} finally {
  await db.close();
}
