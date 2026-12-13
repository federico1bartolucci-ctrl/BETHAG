import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const src = await readFile(new URL("../src/RegisterPage.tsx", import.meta.url), "utf8");
const migration = await readFile(new URL("../supabase/rebuild/proposed-forward-migrations/20261123050000_atomic_work_progress_payment_registration.sql", import.meta.url), "utf8");
const start = src.indexOf("async function saveProgress(");
const end = src.indexOf("async function saveWorkExpense(", start);
assert.ok(start >= 0 && end > start, "SAL handler must exist");
const handler = src.slice(start, end);
assert.match(handler, /rpc\("create_condominium_work_progress_atomic"/, "SAL creation must use transactional RPC");
assert.doesNotMatch(handler, /\.from\("condominium_work_progress"\)\.insert\(/, "frontend must not directly insert SAL");

const fnStart = migration.indexOf("CREATE OR REPLACE FUNCTION public.create_condominium_work_progress_atomic(");
assert.ok(fnStart >= 0, "atomic SAL creation RPC must exist");
const fn = migration.slice(fnStart);
assert.match(fn, /from public\.condominium_works[\s\S]*for update/, "parent work row must be locked to serialize SAL creation");
const triggerStart = migration.indexOf("CREATE OR REPLACE FUNCTION public.validate_condominium_work_progress_accounting_links(");
const triggerEnd = migration.indexOf("REVOKE ALL ON FUNCTION public.validate_condominium_work_progress_accounting_links()", triggerStart);
assert.ok(triggerStart >= 0 && triggerEnd > triggerStart, "accounting-link trigger function must exist");
const triggerFn = migration.slice(triggerStart, triggerEnd);
assert.match(triggerFn, /from public\.condominium_works[\s\S]*for update/, "direct SAL inserts and updates must lock the parent work");
assert.match(triggerFn, /new\.workspace_id is distinct from w\.workspace_id[\s\S]*new\.condominium_id is distinct from w\.condominium_id/,
  "trigger must reject SAL rows outside the work workspace/condominium");
assert.match(triggerFn, /v_total_sal[\s\S]*approved_amount[\s\S]*raise exception/,
  "database trigger must enforce cumulative SAL cap even for direct table writes");
assert.match(migration, /REVOKE ALL ON FUNCTION public\.validate_condominium_work_progress_accounting_links\(\)[\s\S]*FROM PUBLIC, anon, authenticated, service_role/,
  "trigger-only helper must not expose direct EXECUTE");
assert.match(src, /async function registerProgressPayment[\s\S]*rpc\("register_condominium_work_progress_payment"/,
  "partial SAL payments must use the atomic payment RPC");
assert.match(src, /async function recordProgressPayment[\s\S]*rpc\("record_condominium_work_progress_payment"/,
  "full SAL payments must use the atomic payment RPC");
assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS condominium_work_events_sal_payment_idempotency_uidx/,
  "payment event idempotency keys must be unique per workspace");
assert.match(migration, /p_idempotency_key text/,
  "both payment RPCs must require a request idempotency key");
assert.match(migration, /data->>'idempotencyKey'[\s\S]*return v_existing\.payment_entry_id/,
  "a retry with the same request key must return the existing ledger movement");
assert.match(migration, /Chiave idempotenza già utilizzata per una richiesta diversa/,
  "reusing a key for a different payment payload must fail closed");

assert.match(src, /from "\.\/lib\/salPaymentRequestKey\.mjs"/, "RegisterPage must use the tested request-id helper module");
assert.match(src, /getSalPaymentRequestStorage\(\)/, "payment forms must use the request-id storage helper");
assert.match(src, /invokeSalPaymentRpcWithIdempotency/, "payment forms must use the atomic idempotent RPC helper");
assert.match(src, /p_idempotency_key:requestId/, "partial and full payment RPCs must receive the stable request key");
assert.match(handler, /requireValidSalPercentage\(progressForm\.percentage\)/, "Register must reject invalid percentages before calling the RPC");
assert.doesNotMatch(handler, /Math\.min\(100,\s*Math\.max\(0,/, "Register must not silently clamp SAL percentages");
assert.match(src, /percentage:e\.target\.value/, "Register must preserve blank percentage input for validation");
assert.doesNotMatch(src, /percentage:Number\(e\.target\.value\)/, "Register must not coerce a blank percentage to zero");
assert.match(fn, /if p_percentage is null or p_percentage<0 or p_percentage>100 then[\s\S]*percentuale del SAL deve essere compresa tra 0 e 100/i, "database must reject null, negative and over-100 percentages");
assert.match(fn, /select percentage into v_previous_percentage[\s\S]*order by progress_date desc,progress_no desc,created_at desc[\s\S]*select percentage into v_next_percentage[\s\S]*order by progress_date asc,progress_no asc,created_at asc/i, "database must compare a new cumulative SAL snapshot with its chronological neighbours");
assert.match(fn, /v_previous_percentage is not null[\s\S]*v_percentage<v_previous_percentage[\s\S]*v_next_percentage is not null[\s\S]*v_percentage>v_next_percentage/i, "database must reject decreases and snapshots exceeding the next chronological SAL");
assert.doesNotMatch(fn, /v_total_percentage\s*\+\s*v_percentage\s*>\s*100/i, "database must not add cumulative SAL snapshots");
assert.doesNotMatch(fn, /least\(100,\s*greatest\(0,\s*coalesce\(p_percentage/i, "database must not clamp invalid SAL percentages");
assert.doesNotMatch(fn, /least\(100,\s*v_total_percentage\+v_percentage/i, "database must not clamp cumulative SAL percentages");
assert.match(src, /from "\.\/lib\/salPaymentIdempotency\.mjs"/,
  "RegisterPage must use the tested idempotency helper module");
  "partial-payment form must recover a payload-bound key across reload/retry");
  "successful payment must clear the pending retry key");
  "partial-payment RPC must receive the stable form key");
  "full-payment retries must use a stable per-SAL key");
assert.match(fn, /approved_amount[\s\S]*v_total_amount[\s\S]*raise exception/, "approved amount guard must be enforced server-side");
assert.match(fn, /p_status not in \('Presentato','Verificato','Approvato','Contestato'\)[\s\S]*Stato SAL non valido/, "paid or unsupported status must be rejected at database level");

const progressFormStart = src.indexOf('<form className="modal-card" onSubmit={saveProgress}');
const progressFormEnd = src.indexOf("</form>", progressFormStart);
assert.ok(progressFormStart >= 0 && progressFormEnd > progressFormStart, "SAL creation form must exist");
const progressFormMarkup = src.slice(progressFormStart, progressFormEnd);
assert.doesNotMatch(progressFormMarkup, /<option>Pagato<\/option>/, "SAL creation form must not expose the paid status");
assert.match(fn, /insert into public\.condominium_work_progress[\s\S]*update public\.condominium_works[\s\S]*get diagnostics v_updated=row_count[\s\S]*if v_updated<>1/, "SAL insert and progress synchronization must be inside one transactional function with affected-row guard");
assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.create_condominium_work_progress_atomic[\s\S]*TO authenticated, service_role/, "RPC execution grants must be explicitly defined");
assert.match(handler, /Number\(progressForm\.paid_amount\|\|0\)>0[\s\S]*Registra pagamento/, "frontend must prevent an unlinked initial payment");
assert.doesNotMatch(progressFormMarkup, /label>Importo pagato<input[^>]*value=\{progressForm\.paid_amount\}/, "SAL form must not expose editable initial paid amount");
assert.match(progressFormMarkup, /Importo pagato[\s\S]*i pagamenti si registrano dopo la creazione del SAL/, "SAL UI must explain payment registration workflow");
assert.match(fn, /if v_paid>0 then[\s\S]*Registra pagamento[\s\S]*end if;/, "database must reject initial paid amounts without ledger registration");

console.log("PASS SAL creation atomicity: client RPC, parent lock, cumulative budget validation, insert+progress update and row-count guard.");
