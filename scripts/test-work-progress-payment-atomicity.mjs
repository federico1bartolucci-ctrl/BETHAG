import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { getOrCreateSalPaymentRequestId, invokeSalPaymentRpcWithIdempotency } from "../src/lib/salPaymentRequestKey.mjs";
const baselineFunctionsPath="supabase/migrations/20261017000003_bethag_baseline_functions.sql";
const migrationPath="supabase/rebuild/proposed-forward-migrations/20261123050000_atomic_work_progress_payment_registration.sql";
const baselineSource=await readFile(baselineFunctionsPath,"utf8");
const migrationSource=await readFile(migrationPath,"utf8");
const registerPageSource=await readFile("src/RegisterPage.tsx","utf8");
function extractFunction(source,signature){
 const start=source.indexOf("CREATE OR REPLACE FUNCTION "+signature+"(");assert.notEqual(start,-1,"Missing baseline function: "+signature);
 const marker="AS $function$",delimiter="$function$";const bodyStart=source.indexOf(marker,start);assert.notEqual(bodyStart,-1,"Function body not found: "+signature);
 const bodyEnd=source.indexOf(delimiter,bodyStart+marker.length);assert.notEqual(bodyEnd,-1,"Function body not closed: "+signature);
 return source.slice(start,bodyEnd+delimiter.length).trimEnd()+";";
}
const validationFunction=extractFunction(baselineSource,"public.validate_condominium_work_progress_accounting_links");
const summaryFunction=extractFunction(baselineSource,"public.sync_condominium_work_financial_summary");
const summaryTriggerFunction=extractFunction(baselineSource,"public.sync_condominium_work_financial_summary_trigger");
const db=new PGlite();
const workspace="11111111-1111-4111-8111-111111111111",condominium="22222222-2222-4222-8222-222222222222";
const workA="33333333-3333-4333-8333-333333333333",progressA="44444444-4444-4444-8444-444444444444",progressB="55555555-5555-4555-8555-555555555555";
const workB="66666666-6666-4666-8666-666666666666",progressC="77777777-7777-4777-8777-777777777777",progressD="88888888-8888-4888-8888-888888888888";
const workC="bbbbbbbb-cccc-4bbb-8bbb-bbbbbbbbbbbb";
const oldPayment1="99999999-9999-4999-8999-999999999991",oldPayment2="99999999-9999-4999-8999-999999999992";
const today=new Date().toISOString().slice(0,10),year=Number(today.slice(0,4)),yearStart=year+"-01-01",yearEnd=year+"-12-31",nextYearDate=(year+1)+"-01-01";
const fiscalYearId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
async function ledgerCount(){return (await db.query("SELECT count(*)::int AS n FROM public.condominium_ledger_entries")).rows[0].n;}
async function progressRow(id){const r=await db.query("SELECT paid_amount,ledger_entry_id,payment_entry_id,status FROM public.condominium_work_progress WHERE id=$1",[id]);assert.equal(r.rows.length,1);return r.rows[0];}
async function directPayment(id,amount,progressId){
 await db.query("INSERT INTO public.condominium_ledger_entries(id,workspace_id,condominium_id,fiscal_year_id,entry_date,direction,category,description,amount,payment_status,due_date,notes,data) VALUES($1,$2,$3,$4,$5,'Uscita','Pagamento SAL','Test pagamento SAL',$6,'Pagato',$5,'',pg_catalog.jsonb_build_object('work_id',$7::uuid,'progress_id',$8::uuid,'source','SAL pagamento'))",[id,workspace,condominium,fiscalYearId,today,amount,workA,progressId]);
}
try{
 await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
 await db.exec("CREATE TABLE public.condominium_works(id uuid PRIMARY KEY,workspace_id uuid NOT NULL,condominium_id uuid NOT NULL,title text NOT NULL,supplier_id uuid,approved_amount numeric NOT NULL DEFAULT 0,actual_amount numeric NOT NULL DEFAULT 0,paid_amount numeric NOT NULL DEFAULT 0,remaining_amount numeric NOT NULL DEFAULT 0,progress_percent numeric NOT NULL DEFAULT 0,payment_status text NOT NULL DEFAULT 'Nessun importo',updated_at timestamptz NOT NULL DEFAULT now()); CREATE TABLE public.condominium_fiscal_years(id uuid PRIMARY KEY,workspace_id uuid NOT NULL,condominium_id uuid NOT NULL,start_date date NOT NULL,end_date date NOT NULL,status text NOT NULL); CREATE TABLE public.condominium_ledger_entries(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,condominium_id uuid NOT NULL,fiscal_year_id uuid,entry_date date NOT NULL,direction text NOT NULL,category text NOT NULL,description text NOT NULL,amount numeric(14,2) NOT NULL,payment_status text NOT NULL,due_date date,supplier_id uuid,notes text NOT NULL DEFAULT '',data jsonb NOT NULL DEFAULT '{}'::jsonb); CREATE TABLE public.condominium_work_progress(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,condominium_id uuid NOT NULL,work_id uuid NOT NULL,progress_no integer NOT NULL,progress_date date NOT NULL,title text NOT NULL DEFAULT '',status text NOT NULL DEFAULT 'Presentato',percentage numeric NOT NULL DEFAULT 0,amount numeric NOT NULL DEFAULT 0,paid_amount numeric NOT NULL DEFAULT 0,notes text NOT NULL DEFAULT '',created_at timestamptz NOT NULL DEFAULT now(),ledger_entry_id uuid REFERENCES public.condominium_ledger_entries(id),payment_entry_id uuid REFERENCES public.condominium_ledger_entries(id),CHECK(amount>=0 AND paid_amount>=0 AND paid_amount<=amount),CHECK(progress_no>0 AND percentage>=0 AND percentage<=100),UNIQUE(work_id,progress_no)); CREATE TABLE public.condominium_work_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,condominium_id uuid NOT NULL,work_id uuid NOT NULL,event_type text NOT NULL,event_date date NOT NULL,title text NOT NULL,description text NOT NULL,amount numeric NOT NULL DEFAULT 0,data jsonb NOT NULL DEFAULT '{}'::jsonb);");
 await db.exec(validationFunction);await db.exec(summaryFunction);await db.exec(summaryTriggerFunction);
 await db.exec("CREATE TRIGGER validate_condominium_work_progress_accounting_links BEFORE INSERT OR UPDATE ON public.condominium_work_progress FOR EACH ROW EXECUTE FUNCTION public.validate_condominium_work_progress_accounting_links(); CREATE TRIGGER sync_condominium_work_financial_summary AFTER INSERT OR UPDATE ON public.condominium_work_progress FOR EACH ROW EXECUTE FUNCTION public.sync_condominium_work_financial_summary_trigger();");
 await db.query("INSERT INTO public.condominium_fiscal_years(id,workspace_id,condominium_id,start_date,end_date,status) VALUES($1,$2,$3,$4,$5,'Aperto')",[fiscalYearId,workspace,condominium,yearStart,yearEnd]);
 await db.query("INSERT INTO public.condominium_works(id,workspace_id,condominium_id,title,approved_amount) VALUES($1,$2,$3,'Intervento A',200),($4,$2,$3,'Intervento B',100)",[workA,workspace,condominium,workB]);
 await db.query("INSERT INTO public.condominium_works(id,workspace_id,condominium_id,title,approved_amount) VALUES($1,$2,$3,'Intervento C',100)",[workC,workspace,condominium]);
 await db.query("INSERT INTO public.condominium_work_progress(id,workspace_id,condominium_id,work_id,progress_no,progress_date,title,amount,paid_amount) VALUES($1,$2,$3,$4,1,$5,'SAL 1',100,0),($6,$2,$3,$4,2,$5,'SAL 2',100,0)",[progressA,workspace,condominium,workA,today,progressB]);
 await db.query("INSERT INTO public.condominium_work_progress(id,workspace_id,condominium_id,work_id,progress_no,progress_date,title,amount,paid_amount) VALUES($1,$2,$3,$4,1,$5,'SAL 1',50,25),($6,$2,$3,$4,2,$5,'SAL 2',50,20)",[progressC,workspace,condominium,workB,today,progressD]);
 // Reproduce the old two-request flow: insert ledger, then update cumulative SAL.
 await directPayment(oldPayment1,60,progressA);await db.query("UPDATE public.condominium_work_progress SET paid_amount=60,payment_entry_id=$1 WHERE id=$2",[oldPayment1,progressA]);
 await directPayment(oldPayment2,40,progressA);
 await assert.rejects(()=>db.query("UPDATE public.condominium_work_progress SET paid_amount=100,payment_entry_id=$1 WHERE id=$2",[oldPayment2,progressA]),/pagato del SAL supera/i);
 assert.equal(await ledgerCount(),2);assert.equal(Number((await progressRow(progressA)).paid_amount),60);
 console.log("PASS baseline defect reproduced: second partial payment rejected and second ledger movement orphaned.");
 // Reset reproduction and apply the proposed RPC migration.
 await db.query("UPDATE public.condominium_work_progress SET paid_amount=0,payment_entry_id=null,status='Presentato' WHERE id=$1",[progressA]);
 await db.query("DELETE FROM public.condominium_ledger_entries WHERE id=$1 OR id=$2",[oldPayment1,oldPayment2]);
 await db.exec(migrationSource);
 const createSal=(workId,progressNo,percentage)=>db.query(
  "SELECT public.create_condominium_work_progress_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS progress_id",
  [workspace,condominium,workId,progressNo,today,"SAL "+progressNo,"Presentato",percentage,0,0,"percentage regression"],
 );
 // Cumulative snapshots 30 -> 50 -> 70 must be accepted; they must not be summed to 150.
 await db.query("INSERT INTO public.condominium_works(id,workspace_id,condominium_id,title,approved_amount) VALUES($1,$2,$3,'Intervento percentuali',100)",["aaaaaaaa-1111-4111-8111-111111111111",workspace,condominium]);
 const workPercent="aaaaaaaa-1111-4111-8111-111111111111";
 assert.ok((await createSal(workPercent,1,30)).rows[0].progress_id);
 assert.ok((await createSal(workPercent,2,50)).rows[0].progress_id);
 assert.ok((await createSal(workPercent,3,70)).rows[0].progress_id);
 assert.equal(Number((await db.query("SELECT progress_percent FROM public.condominium_works WHERE id=$1",[workPercent])).rows[0].progress_percent),70,"parent progress must equal latest cumulative SAL, not the sum");
 const beforeRegression=await db.query("SELECT count(*)::int AS n FROM public.condominium_work_progress WHERE work_id=$1",[workPercent]);
 await assert.rejects(()=>createSal(workPercent,4,60),/non può diminuire/i,"a later cumulative SAL must not regress");
 const afterRegression=await db.query("SELECT count(*)::int AS n FROM public.condominium_work_progress WHERE work_id=$1",[workPercent]);
 assert.equal(afterRegression.rows[0].n,beforeRegression.rows[0].n,"regressive SAL must not be inserted");
 const workBoundary="aaaaaaaa-2222-4222-8222-222222222222";
 await db.query("INSERT INTO public.condominium_works(id,workspace_id,condominium_id,title,approved_amount) VALUES($1,$2,$3,'Intervento limiti',100)",[workBoundary,workspace,condominium]);
 assert.ok((await createSal(workBoundary,1,0)).rows[0].progress_id,"0 percent must remain a valid boundary");
 assert.ok((await createSal(workBoundary,2,100)).rows[0].progress_id,"100 percent must remain a valid boundary");
 const beforeInvalidPercentage=await db.query("SELECT count(*)::int AS n FROM public.condominium_work_progress WHERE work_id=$1",[workBoundary]);
 for(const invalidPercentage of [-0.01,100.01,null]) await assert.rejects(()=>createSal(workBoundary,3,invalidPercentage),/percentuale del SAL deve essere compresa tra 0 e 100/i);
 const afterInvalidPercentage=await db.query("SELECT count(*)::int AS n FROM public.condominium_work_progress WHERE work_id=$1",[workBoundary]);
 assert.equal(afterInvalidPercentage.rows[0].n,beforeInvalidPercentage.rows[0].n,"invalid percentage inputs must not create SAL rows");
 const workRegression="aaaaaaaa-3333-4333-8333-333333333333";
 await db.query("INSERT INTO public.condominium_works(id,workspace_id,condominium_id,title,approved_amount) VALUES($1,$2,$3,'Intervento ordine',100)",[workRegression,workspace,condominium]);
 await createSal(workRegression,1,50);
 await createSal(workRegression,3,80);
 await assert.rejects(()=>createSal(workRegression,2,90),/non può superare il SAL successivo/i,"an inserted SAL must not exceed the next chronological cumulative snapshot");
 console.log("PASS SAL cumulative percentage runtime regression: 30/50/70 accepted, parent remains 70, regressions against previous/next SAL rejected, 0/100 boundaries preserved.");
 const partialRpc=(amount,progressId=progressA,date=today,notes="runtime regression",requestId)=>db.query("SELECT public.register_condominium_work_progress_payment($1,$2,$3,$4,$5,$6,$7,$8) AS payment_entry_id",[workspace,condominium,workA,progressId,requestId,date,amount,notes]);
 const partialRequest1="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
 const partialRequest2="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
 const partialRequest3="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3";
 const partialRequest4="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4";
 const first=(await partialRpc(60,progressA,today,"runtime regression",partialRequest1)).rows[0].payment_entry_id;
 const afterFirst=await ledgerCount();
 const firstRetry=(await partialRpc(60,progressA,today,"runtime regression",partialRequest1)).rows[0].payment_entry_id;
 assert.equal(firstRetry,first,"retry after a committed response loss must return the original payment ID");
await assert.rejects(()=>partialRpc(60,progressA,today,"different notes",partialRequest1),/SAL_PAYMENT_IDEMPOTENCY_KEY_REUSED/i);
assert.equal(await ledgerCount(),afterFirst,"reusing a payment request ID with changed notes must not create or accept another movement");
 assert.equal(await ledgerCount(),afterFirst,"same idempotency key must not create another ledger movement");
 assert.equal((await db.query("SELECT count(*)::int AS n FROM public.condominium_work_events WHERE work_id=$1 AND data->>'progressId'=$2",[workA,progressA])).rows[0].n,1,"retry must not duplicate the work event");
 const beforeMismatch=await ledgerCount();
 await assert.rejects(()=>partialRpc(61,progressA,today,"runtime regression",partialRequest1),/SAL_PAYMENT_IDEMPOTENCY_KEY_REUSED/i);
 await assert.rejects(()=>partialRpc(25,progressB,today,"runtime regression",partialRequest1),/SAL_PAYMENT_IDEMPOTENCY_KEY_REUSED/i);
 assert.equal(await ledgerCount(),beforeMismatch,"reusing a request key for different payment data must not write");
 const second=(await partialRpc(40,progressA,today,"runtime regression",partialRequest2)).rows[0].payment_entry_id;
 assert.notEqual(first,second);assert.equal(Number((await progressRow(progressA)).paid_amount),100);assert.equal((await progressRow(progressA)).payment_entry_id,second);
 assert.equal((await db.query("SELECT count(*)::int AS n FROM public.condominium_work_events WHERE work_id=$1 AND data->>'progressId'=$2",[workA,progressA])).rows[0].n,2,"two distinct partial payments must create two events");
 assert.equal((await db.query("SELECT count(*)::int AS n FROM public.condominium_ledger_entries WHERE data->>'progress_id'=$1 AND data->>'source'='SAL pagamento'",[progressA])).rows[0].n,2);
 const beforeOverpay=await ledgerCount();await assert.rejects(()=>partialRpc(0.01,progressA,today,"runtime regression",partialRequest3),/supera l'importo residuo del SAL/i);assert.equal(await ledgerCount(),beforeOverpay);
 // Forced post-insert update failures prove the RPC rolls the ledger insert back.
 await db.exec("CREATE FUNCTION public.test_fail_work_progress_payment_update() RETURNS trigger LANGUAGE plpgsql AS $function$ BEGIN IF new.id='55555555-5555-4555-8555-555555555555'::uuid AND new.payment_entry_id IS NOT NULL AND new.paid_amount>old.paid_amount THEN RAISE EXCEPTION 'forced partial-payment update failure'; END IF; IF new.id='88888888-8888-4888-8888-888888888888'::uuid AND new.ledger_entry_id IS NOT NULL AND old.ledger_entry_id IS NULL THEN RAISE EXCEPTION 'forced full-payment update failure'; END IF; RETURN new; END; $function$; CREATE TRIGGER zzz_test_fail_work_progress_payment_update BEFORE UPDATE ON public.condominium_work_progress FOR EACH ROW EXECUTE FUNCTION public.test_fail_work_progress_payment_update();");
 const beforeForcedPartial=await ledgerCount();await assert.rejects(()=>partialRpc(25,progressB,today,"runtime regression",partialRequest4),/forced partial-payment update failure/i);assert.equal(await ledgerCount(),beforeForcedPartial);assert.equal(Number((await progressRow(progressB)).paid_amount),0);assert.equal((await db.query("SELECT count(*)::int AS n FROM public.condominium_work_events WHERE work_id=$1 AND data->>'progressId'=$2",[workA,progressB])).rows[0].n,0,"failed partial payment must roll back its event");
 const fullRpc=(progressId,notes,requestId)=>db.query("SELECT public.record_condominium_work_progress_payment($1,$2,$3,$4,$5,$6,$7) AS payment_entry_id",[workspace,condominium,workB,progressId,requestId,today,notes]);
 const fullRequest1="cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
 const fullRequest2="cccccccc-cccc-4ccc-8ccc-ccccccccccc2";
 const full=(await fullRpc(progressC,"",fullRequest1)).rows[0].payment_entry_id;assert.ok(full);const fullRow=await progressRow(progressC);assert.equal(fullRow.ledger_entry_id,full);assert.equal(fullRow.status,"Pagato");assert.equal(await ledgerCount(),beforeForcedPartial+1);const fullNotes=(await db.query("SELECT notes FROM public.condominium_ledger_entries WHERE id=$1",[full])).rows[0].notes;assert.equal(fullNotes,"Pagamento collegato al SAL 1","full-payment note prefix must be added exactly once by the RPC");assert.match(registerPageSource,/notes:"",invoke:requestId=>supabase\.rpc\("record_condominium_work_progress_payment"[\s\S]*?p_notes:""\}\)\}\)/,"Register full-payment caller must pass raw optional notes, not a preformatted prefix.");
 const fullCountAfterFirst=await ledgerCount();
 const fullRetry=(await fullRpc(progressC,"",fullRequest1)).rows[0].payment_entry_id;
 assert.equal(fullRetry,full,"full-payment retry must return the original payment ID");
await assert.rejects(()=>fullRpc(progressC,"different full-payment notes",fullRequest1),/SAL_PAYMENT_IDEMPOTENCY_KEY_REUSED/i);
assert.equal(await ledgerCount(),fullCountAfterFirst,"reusing a full-payment request ID with changed notes must be rejected");
 assert.equal(await ledgerCount(),fullCountAfterFirst,"full-payment retry must not duplicate the ledger movement");
 assert.equal((await db.query("SELECT count(*)::int AS n FROM public.condominium_work_events WHERE work_id=$1 AND data->>'progressId'=$2",[workB,progressC])).rows[0].n,1,"full-payment retry must not duplicate its event");
 const beforeForcedFull=await ledgerCount();await assert.rejects(()=>fullRpc(progressD,"full payment regression",fullRequest2),/forced full-payment update failure/i);assert.equal(await ledgerCount(),beforeForcedFull);assert.equal((await progressRow(progressD)).ledger_entry_id,null);assert.equal((await db.query("SELECT count(*)::int AS n FROM public.condominium_work_events WHERE work_id=$1 AND data->>'progressId'=$2",[workB,progressD])).rows[0].n,0,"failed full payment must roll back its event");
 await db.exec("DROP TRIGGER zzz_test_fail_work_progress_payment_update ON public.condominium_work_progress; DROP FUNCTION public.test_fail_work_progress_payment_update();");
 const beforeMissingRequest=await ledgerCount();await assert.rejects(()=>partialRpc(1,progressB,today,"runtime regression",null),/Identificativo richiesta pagamento obbligatorio/i);assert.equal(await ledgerCount(),beforeMissingRequest);
 const beforeInvalidDate=await ledgerCount();await assert.rejects(()=>partialRpc(1,progressA,nextYearDate,"runtime regression","dddddddd-dddd-4ddd-8ddd-ddddddddddd1"),/Non esiste un esercizio aperto/i);assert.equal(await ledgerCount(),beforeInvalidDate);
 console.log("PASS atomic payment runtime: cumulative partials, idempotent lost-response retries, request-key payload binding, overpayment rejection, full-payment linking, and rollback on update failure.");
}finally{await db.close();}


class MemoryStorage {
  constructor() { this.values = new Map(); }
  getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}
// Reproduce the pre-fix cross-tab race: two independent tabs can both read
// an empty localStorage slot before either writes its freshly generated UUID.
const raceScope = { workspaceId: workspace, actorId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", condominiumId: condominium, workId: workA, progressId: progressA, entryDate: today, amount: 12.34, notes: "cross-tab race" };
const raceIdA = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeea1";
const raceIdB = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeea2";
class ReentrantRaceStorage extends MemoryStorage {
  constructor() { super(); this.reentered = false; this.nestedId = null; }
  getItem(key) {
    if (!this.reentered && !this.values.has(key)) {
      this.reentered = true;
      this.nestedId = getOrCreateSalPaymentRequestId({
        storage: this, ...raceScope, createId: () => raceIdB,
      });
      return null; // the outer tab already observed the empty slot
    }
    return super.getItem(key);
  }
}
const raceStorage = new ReentrantRaceStorage();
const outerRaceId = getOrCreateSalPaymentRequestId({
  storage: raceStorage, ...raceScope, createId: () => raceIdA,
});
assert.notEqual(outerRaceId, raceStorage.nestedId,
  "baseline reproduction: simultaneous tabs can mint distinct request IDs from the same empty localStorage slot");
console.log("PASS baseline defect reproduced: concurrent tabs can mint distinct SAL payment request IDs before either localStorage write is observed.");

class MemoryLockManager {
  constructor() { this.tails = new Map(); }
  request(name, _options, callback) {
    const previous = this.tails.get(name) || Promise.resolve();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const tail = previous.then(() => gate);
    this.tails.set(name, tail);
    return previous.then(() => callback({ name })).finally(() => {
      release();
      if (this.tails.get(name) === tail) this.tails.delete(name);
    });
  }
}
const clientLockManager = new MemoryLockManager();
const lockedStorage = new MemoryStorage();
const lockedScope = { storage: lockedStorage, lockManager: clientLockManager, ...raceScope };
let committedByRequest = new Map();
let rpcCallCount = 0;
const concurrentOutcomes = await Promise.all([
  invokeSalPaymentRpcWithIdempotency({
    ...lockedScope, createId: () => raceIdA,
    invoke: async requestId => {
      rpcCallCount += 1;
      committedByRequest.set(requestId, "99999999-9999-4999-8999-999999999993");
      await new Promise(resolve => setTimeout(resolve, 5));
      throw new TypeError("response lost after commit");
    },
  }).catch(error => error),
  invokeSalPaymentRpcWithIdempotency({
    ...lockedScope, createId: () => raceIdB,
    invoke: async requestId => {
      rpcCallCount += 1;
      const paymentId = committedByRequest.get(requestId);
      assert.ok(paymentId, "second tab must retry the first tab's committed idempotency key");
      return { data: paymentId, error: null };
    },
  }),
]);
assert.equal(concurrentOutcomes[0]?.code, "SAL_PAYMENT_OUTCOME_UNCONFIRMED");
assert.equal(concurrentOutcomes[1].requestId, raceIdA);
assert.equal(rpcCallCount, 2, "one ambiguous attempt and one same-key reconciliation attempt are expected");
assert.equal(committedByRequest.size, 1, "concurrent tabs must not mint a second logical payment request");
assert.equal(lockedStorage.values.size, 0, "confirmed cross-tab retry must clear the shared request key");
console.log("PASS runtime: Web Locks serialize same-SAL payment retries across tabs and reuse the committed request ID after a lost response.");

const clientStorage = new MemoryStorage();
const clientScope = { storage: clientStorage, lockManager: clientLockManager, workspaceId: workspace, actorId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", condominiumId: condominium, workId: workA, progressId: progressA, entryDate: today, amount: 12.34, notes: "runtime regression" };
const clientRequest1 = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";
const clientRequest2 = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2";
let simulatedCommittedRequestId = null, simulatedPaymentId = null;
await assert.rejects(() => invokeSalPaymentRpcWithIdempotency({
  ...clientScope, createId: () => clientRequest1,
  invoke: async requestId => { simulatedCommittedRequestId = requestId; simulatedPaymentId = "99999999-9999-4999-8999-999999999993"; throw new TypeError("fetch failed after PostgreSQL commit"); },
}), error => error?.code === "SAL_PAYMENT_OUTCOME_UNCONFIRMED");
assert.equal(clientStorage.values.size, 1, "ambiguous transport outcome must retain the request key");
let changedPayloadInvoked = false;
await assert.rejects(() => invokeSalPaymentRpcWithIdempotency({
  ...clientScope, amount: 13.34, createId: () => clientRequest2,
  invoke: async () => { changedPayloadInvoked = true; return { data: "unused", error: null }; },
}), error => error?.code === "SAL_PAYMENT_REQUEST_PENDING_DIFFERENT_PAYLOAD");
assert.equal(changedPayloadInvoked, false, "changed payment must not bypass an unresolved request key");
let changedNotesInvoked = false;
await assert.rejects(() => invokeSalPaymentRpcWithIdempotency({
  ...clientScope, notes: "different notes", createId: () => clientRequest2,
  invoke: async () => { changedNotesInvoked = true; return { data: "unused", error: null }; },
}), error => error?.code === "SAL_PAYMENT_REQUEST_PENDING_DIFFERENT_PAYLOAD");
assert.equal(changedNotesInvoked, false, "changed payment notes must not bypass an unresolved request key");
const clientRetry = await invokeSalPaymentRpcWithIdempotency({
  ...clientScope, createId: () => clientRequest2,
  invoke: async requestId => { assert.equal(requestId, simulatedCommittedRequestId); return { data: simulatedPaymentId, error: null }; },
});
assert.equal(clientRetry.paymentEntryId, simulatedPaymentId);
assert.equal(clientRetry.requestId, clientRequest1);
assert.equal(clientStorage.values.size, 0, "confirmed retry must clear the request key");
const nextPayment = await invokeSalPaymentRpcWithIdempotency({
  ...clientScope, createId: () => clientRequest2,
  invoke: async () => ({ data: "99999999-9999-4999-8999-999999999994", error: null }),
});
assert.equal(nextPayment.requestId, clientRequest2, "confirmed prior payment allows a new independent request");
const otherActorPayment = await invokeSalPaymentRpcWithIdempotency({
  ...clientScope,
  actorId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  createId: () => "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3",
  invoke: async () => ({ data: "99999999-9999-4999-8999-999999999995", error: null }),
});
assert.equal(otherActorPayment.requestId, "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3", "a different authenticated user must not inherit another user's pending browser key");
const rejectedStorage = new MemoryStorage();
await assert.rejects(() => invokeSalPaymentRpcWithIdempotency({
  ...clientScope, storage: rejectedStorage, progressId: progressB,
  createId: () => "ffffffff-ffff-4fff-8fff-fffffffffff1",
  invoke: async () => ({ data: null, error: Object.assign(new Error("row-level security violation"), { code: "42501" }) }),
}), /row-level security violation/);
assert.equal(rejectedStorage.values.size, 0, "definitive SQL rejection must release the request key");
console.log("PASS runtime: SAL payment client reuses request IDs after ambiguous outcomes, blocks changed amount and note retries, scopes browser keys by authenticated user, and releases keys only after confirmed success or definitive SQL rejection.");
