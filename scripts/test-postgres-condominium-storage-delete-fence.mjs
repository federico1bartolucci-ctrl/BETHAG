import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";

const pgHost = process.env.PGHOST || "";
const pgPort = process.env.PGPORT || "";
const pgUser = process.env.PGUSER || "";
const pgDatabase = process.env.PGDATABASE || "";
assert.ok(["localhost", "127.0.0.1", "::1"].includes(pgHost), "Only disposable loopback PostgreSQL is allowed");
assert.equal(pgPort, "5432", "PostgreSQL fence test requires port 5432");
assert.equal(pgUser, "postgres", "PostgreSQL fence test requires postgres");
assert.equal(pgDatabase, "bethag_test", "Refusing non-bootstrap database");

const testDatabase = "bethag_condominium_delete_fence_test";
const userId = "10000000-0000-4000-8000-000000000001";
const workspace = "20000000-0000-4000-8000-000000000001";
const condo1 = "30000000-0000-4000-8000-000000000001";
const condo2 = "30000000-0000-4000-8000-000000000002";
const condo3 = "30000000-0000-4000-8000-000000000003";
const condo4 = "30000000-0000-4000-8000-000000000004";

function psql(database, sql) {
  return execFileSync("psql", ["-X","--no-psqlrc","--host",pgHost,"--port",pgPort,
    "--username",pgUser,"--dbname",database,"-v","ON_ERROR_STOP=1","-A","-t"], {
    input:sql,encoding:"utf8",env:process.env,maxBuffer:10*1024*1024,
  }).trim();
}
function psqlFile(database,file) {
  return execFileSync("psql", ["-X","--no-psqlrc","--host",pgHost,"--port",pgPort,
    "--username",pgUser,"--dbname",database,"-v","ON_ERROR_STOP=1","-f",file], {
    encoding:"utf8",env:process.env,maxBuffer:10*1024*1024,
  });
}
function psqlAsync(sql,marker=null) {
  let resolveReady;
  const ready=new Promise(resolve=>{resolveReady=resolve;});
  const done=new Promise((resolve,reject)=>{
    const child=spawn("psql",["-X","--no-psqlrc","--host",pgHost,"--port",pgPort,
      "--username",pgUser,"--dbname",testDatabase,"-v","ON_ERROR_STOP=1","-A","-t"],
      {env:process.env,stdio:["pipe","pipe","pipe"]});
    let stdout="",stderr="";
    const inspect=()=>{if(marker&&(stdout+stderr).includes(marker))resolveReady();};
    child.stdout.setEncoding("utf8").on("data",chunk=>{stdout+=chunk;inspect();});
    child.stderr.setEncoding("utf8").on("data",chunk=>{stderr+=chunk;inspect();});
    child.on("error",error=>{resolveReady();reject(error);});
    child.on("close",code=>{resolveReady();code===0?resolve(stdout.trim()):reject(new Error("psql exited "+code+": "+(stderr||stdout)));});
    child.stdin.end(sql);
  });
  return {ready,done};
}
function extractJson(output) {
  const line=output.split(/\r?\n/).map(x=>x.trim()).find(x=>x.startsWith("{"));
  assert.ok(line,"RPC JSON snapshot missing: "+output);
  return JSON.parse(line);
}
async function waitForLock(app) {
  for(let i=0;i<60;i++){
    const count=Number(psql(testDatabase,"SELECT count(*) FROM pg_stat_activity WHERE application_name='"+app+"' AND wait_event_type='Lock';"));
    if(count>0)return;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  throw new Error("Expected PostgreSQL lock wait not observed for "+app);
}

const migrationPath="supabase/rebuild/proposed-forward-migrations/20261201190000_atomic_condominium_delete_storage_snapshot.sql";
await readFile(migrationPath,"utf8");
const setup=[
"DO $roles$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF; IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF; IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF; END $roles$;",
"CREATE SCHEMA auth; CREATE SCHEMA private;",
"CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $function$ SELECT NULLIF(current_setting('request.jwt.claim.sub',true),'')::uuid $function$;",
"CREATE FUNCTION private.can_manage_workspace_module(uuid,text) RETURNS boolean LANGUAGE sql STABLE AS $function$ SELECT auth.uid() IS NOT NULL $function$;",
"CREATE FUNCTION public.verify_personal_security_code(text) RETURNS boolean LANGUAGE sql STABLE AS $function$ SELECT false $function$;",
"CREATE TABLE public.user_security_settings(user_id uuid PRIMARY KEY,personal_code_enabled boolean NOT NULL DEFAULT false);",
"CREATE TABLE public.condominiums(id uuid PRIMARY KEY,workspace_id uuid NOT NULL,legacy_id bigint NOT NULL,UNIQUE(workspace_id,legacy_id));",
"CREATE TABLE public.documents(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,condominium_id uuid REFERENCES public.condominiums(id) ON DELETE CASCADE,file_path text,data jsonb NOT NULL DEFAULT '{}'::jsonb);",
"CREATE FUNCTION private.delete_condominium(p_workspace_id uuid,p_legacy_id bigint,p_security_code text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$ DECLARE v_id uuid; BEGIN SELECT c.id INTO v_id FROM public.condominiums c WHERE c.workspace_id=p_workspace_id AND c.legacy_id=p_legacy_id FOR UPDATE; IF v_id IS NULL THEN RAISE EXCEPTION 'Condominio non trovato'; END IF; DELETE FROM public.documents WHERE workspace_id=p_workspace_id AND condominium_id=v_id; DELETE FROM public.condominiums WHERE id=v_id; END; $function$;",
"GRANT USAGE ON SCHEMA public,auth,private TO authenticated;",
"GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;",
"GRANT INSERT,UPDATE,SELECT ON public.documents TO authenticated;",
"GRANT SELECT ON public.condominiums TO authenticated;"
].join("\n");

try {
  psql("postgres","DROP DATABASE IF EXISTS "+testDatabase+" WITH (FORCE);");
  psql("postgres","CREATE DATABASE "+testDatabase+";");
  psql(testDatabase,setup);
  psqlFile(testDatabase,migrationPath);

  psql(testDatabase,[
    "INSERT INTO public.condominiums(id,workspace_id,legacy_id) VALUES ('"+condo1+"','"+workspace+"',1);",
    "INSERT INTO public.documents(workspace_id,condominium_id,file_path,data) VALUES",
    "('"+workspace+"','"+condo1+"','"+workspace+"/condo/a.pdf','{\"storagePath\":\""+workspace+"/condo/a.pdf\"}'::jsonb),",
    "('"+workspace+"','"+condo1+"',NULL,'{\"storagePath\":\""+workspace+"/condo/b.pdf\"}'::jsonb),",
    "('"+workspace+"','"+condo1+"','"+workspace+"/condo/a.pdf','{}'::jsonb),",
    "('"+workspace+"','"+condo1+"',NULL,'{}'::jsonb);"
  ].join("\n"));
  const out=psql(testDatabase,"BEGIN; SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','"+userId+"',true); SELECT public.delete_condominium_with_storage_paths('"+workspace+"',1,NULL); COMMIT;");
  const snap=extractJson(out);
  assert.equal(snap.databaseDeleted,true);
  assert.deepEqual(snap.storagePaths,[workspace+"/condo/a.pdf",workspace+"/condo/b.pdf"]);
  assert.equal(psql(testDatabase,"SELECT count(*) FROM public.condominiums WHERE id='"+condo1+"';"),"0");
  assert.equal(psql(testDatabase,"SELECT count(*) FROM public.documents WHERE condominium_id='"+condo1+"';"),"0");

  psql(testDatabase,"INSERT INTO public.condominiums(id,workspace_id,legacy_id) VALUES ('"+condo2+"','"+workspace+"',2); INSERT INTO public.documents(workspace_id,condominium_id,file_path) VALUES ('"+workspace+"','"+condo2+"','other-workspace/private.pdf');");
  psql(testDatabase,"SELECT set_config('request.jwt.claim.sub','"+userId+"',false); DO $a$ DECLARE m text; BEGIN BEGIN PERFORM public.delete_condominium_with_storage_paths('"+workspace+"',2,NULL); RAISE EXCEPTION 'EXPECTED'; EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS m=MESSAGE_TEXT; IF m<>'CONDOMINIUM_STORAGE_PATH_OUTSIDE_WORKSPACE' THEN RAISE EXCEPTION 'UNEXPECTED: %',m; END IF; END; IF NOT EXISTS(SELECT 1 FROM public.condominiums WHERE id='"+condo2+"') OR NOT EXISTS(SELECT 1 FROM public.documents WHERE condominium_id='"+condo2+"') THEN RAISE EXCEPTION 'INVALID_PATH_DELETE_COMMITTED'; END IF; END $a$;");

  psql(testDatabase,"INSERT INTO public.condominiums(id,workspace_id,legacy_id) VALUES ('"+condo3+"','"+workspace+"',3); INSERT INTO public.documents(workspace_id,condominium_id,file_path,data) VALUES ('"+workspace+"','"+condo3+"','"+workspace+"/current.pdf','{\"storagePath\":\""+workspace+"/legacy.pdf\"}'::jsonb);");
  psql(testDatabase,"SELECT set_config('request.jwt.claim.sub','"+userId+"',false); DO $a$ DECLARE m text; BEGIN BEGIN PERFORM public.delete_condominium_with_storage_paths('"+workspace+"',3,NULL); RAISE EXCEPTION 'EXPECTED'; EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS m=MESSAGE_TEXT; IF m<>'CONDOMINIUM_STORAGE_PATH_CONFLICT' THEN RAISE EXCEPTION 'UNEXPECTED: %',m; END IF; END; IF NOT EXISTS(SELECT 1 FROM public.condominiums WHERE id='"+condo3+"') THEN RAISE EXCEPTION 'CONFLICT_DELETE_COMMITTED'; END IF; END $a$;");

  psql(testDatabase,"INSERT INTO public.condominiums(id,workspace_id,legacy_id) VALUES ('"+condo4+"','"+workspace+"',4);");
  const deleteHolder=psqlAsync("BEGIN; SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','"+userId+"',true); SET application_name='condo-delete-insert-holder'; SELECT public.delete_condominium_with_storage_paths('"+workspace+"',4,NULL); SELECT 'DELETE_HOLDER_READY'; SELECT pg_sleep(1.5); COMMIT;","DELETE_HOLDER_READY");
  await deleteHolder.ready;
  const insertWaiter=psqlAsync("BEGIN; SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','"+userId+"',true); SET application_name='condo-delete-insert-waiter'; SELECT 'INSERT_ATTEMPT'; INSERT INTO public.documents(workspace_id,condominium_id,file_path) VALUES ('"+workspace+"','"+condo4+"','"+workspace+"/late.pdf'); COMMIT;","INSERT_ATTEMPT");
  // Attach the rejection handler immediately: the expected FK failure can
  // arrive while the test is still awaiting the deleting transaction.
  const insertWaiterResult=insertWaiter.done.then(
    value=>({value}),
    error=>({error}),
  );
  await insertWaiter.ready;
  await waitForLock("condo-delete-insert-waiter");
  await deleteHolder.done;
  const insertOutcome=await insertWaiterResult;
  assert.ok(insertOutcome.error,"Insert after delete lock must fail");
  assert.match(String(insertOutcome.error),/foreign key constraint/i);
  assert.equal(psql(testDatabase,"SELECT count(*) FROM public.documents WHERE condominium_id='"+condo4+"';"),"0");

  const condoInsertFirst="30000000-0000-4000-8000-000000000006";
  psql(testDatabase,"INSERT INTO public.condominiums(id,workspace_id,legacy_id) VALUES ('"+condoInsertFirst+"','"+workspace+"',6);");
  const insertHolder=psqlAsync("BEGIN; SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','"+userId+"',true); SET application_name='condo-insert-first-holder'; INSERT INTO public.documents(workspace_id,condominium_id,file_path) VALUES ('"+workspace+"','"+condoInsertFirst+"','"+workspace+"/insert-first.pdf'); SELECT 'INSERT_HOLDER_READY'; SELECT pg_sleep(1.5); COMMIT;","INSERT_HOLDER_READY");
  await insertHolder.ready;
  const deleteWaiter=psqlAsync("BEGIN; SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','"+userId+"',true); SET application_name='condo-insert-first-delete-waiter'; SELECT 'DELETE_ATTEMPT'; SELECT public.delete_condominium_with_storage_paths('"+workspace+"',6,NULL); COMMIT;","DELETE_ATTEMPT");
  await deleteWaiter.ready;
  await waitForLock("condo-insert-first-delete-waiter");
  await insertHolder.done;
  const insertFirstOutput=await deleteWaiter.done;
  assert.ok(extractJson(insertFirstOutput).storagePaths.includes(workspace+"/insert-first.pdf"));

  const condoUpdateFirst="30000000-0000-4000-8000-000000000007";
  psql(testDatabase,"INSERT INTO public.condominiums(id,workspace_id,legacy_id) VALUES ('"+condoUpdateFirst+"','"+workspace+"',7); INSERT INTO public.documents(workspace_id,condominium_id,file_path) VALUES ('"+workspace+"','"+condoUpdateFirst+"','"+workspace+"/old.pdf');");
  const updateHolder=psqlAsync("BEGIN; SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','"+userId+"',true); SET application_name='condo-update-first-holder'; UPDATE public.documents SET file_path='"+workspace+"/new.pdf' WHERE condominium_id='"+condoUpdateFirst+"'; SELECT 'UPDATE_HOLDER_READY'; SELECT pg_sleep(1.5); COMMIT;","UPDATE_HOLDER_READY");
  await updateHolder.ready;
  const deleteAfterUpdate=psqlAsync("BEGIN; SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','"+userId+"',true); SET application_name='condo-update-first-delete-waiter'; SELECT 'DELETE_UPDATE_ATTEMPT'; SELECT public.delete_condominium_with_storage_paths('"+workspace+"',7,NULL); COMMIT;","DELETE_UPDATE_ATTEMPT");
  await deleteAfterUpdate.ready;
  await waitForLock("condo-update-first-delete-waiter");
  await updateHolder.done;
  const updateOutput=await deleteAfterUpdate.done;
  const updateSnapshot=extractJson(updateOutput);
  assert.ok(updateSnapshot.storagePaths.includes(workspace+"/new.pdf"));
  assert.equal(updateSnapshot.storagePaths.includes(workspace+"/old.pdf"),false);

  assert.equal(psql(testDatabase,"SELECT has_function_privilege('anon','public.delete_condominium_with_storage_paths(uuid,bigint,text)','EXECUTE');"),"f");
  assert.equal(psql(testDatabase,"SELECT has_function_privilege('authenticated','public.delete_condominium_with_storage_paths(uuid,bigint,text)','EXECUTE');"),"t");

  console.log(JSON.stringify({status:"PASS",postgres:17,database:testDatabase,assertions:[
    "snapshot returns structured and legacy Storage paths deduplicated",
    "out-of-workspace and conflicting paths fail before deletion",
    "delete-first blocks concurrent INSERT until FK rejects it",
    "insert-first blocks deletion until the new path is included",
    "update-first blocks deletion until the replacement path is included",
    "RPC ACL excludes anon and grants authenticated",
    "all tests run in a disposable local database"
  ]},null,2));
} finally {
  try { psql("postgres","DROP DATABASE IF EXISTS "+testDatabase+" WITH (FORCE);"); } catch {}
}
