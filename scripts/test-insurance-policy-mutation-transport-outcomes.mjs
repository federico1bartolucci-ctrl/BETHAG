import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  getInsurancePolicyRequestFailureMessage,
  runInsurancePolicyRequest,
} from "../src/lib/insurancePolicyMutationRequest.mjs";

const transportError = new TypeError("fetch failed");
const rejectedLookup = await runInsurancePolicyRequest(() => Promise.reject(transportError));
assert.equal(rejectedLookup.status, "unknown");
assert.equal(rejectedLookup.error, transportError);
assert.match(getInsurancePolicyRequestFailureMessage(rejectedLookup, "lookup"), /problema di connessione/);

const rejectedInsert = await runInsurancePolicyRequest(() => Promise.reject(transportError));
assert.equal(rejectedInsert.status, "unknown");
assert.match(
  getInsurancePolicyRequestFailureMessage(rejectedInsert, "create"),
  /Esito del salvataggio non verificabile/,
);
assert.match(
  getInsurancePolicyRequestFailureMessage(rejectedInsert, "create"),
  /Ricarica l'elenco delle polizze prima di riprovare/,
  "an uncertain insert must not invite an immediate duplicate retry",
);

const returnedDatabaseError = { message: "permission denied" };
const failedInsert = await runInsurancePolicyRequest(() => Promise.resolve({
  data: null,
  error: returnedDatabaseError,
}));
assert.equal(failedInsert.status, "failed");
assert.equal(failedInsert.error, returnedDatabaseError);
assert.match(getInsurancePolicyRequestFailureMessage(failedInsert, "create"), /permission denied/);

const successfulInsert = await runInsurancePolicyRequest(() => Promise.resolve({ data: null, error: null }));
assert.equal(successfulInsert.status, "completed", "Supabase insert may validly return null data without an error");

const successfulLookup = await runInsurancePolicyRequest(() => Promise.resolve({
  data: { id: "condominium-db-id" },
  error: null,
}));
assert.equal(successfulLookup.status, "completed");
assert.equal(successfulLookup.data.id, "condominium-db-id");

const malformedResponse = await runInsurancePolicyRequest(() => Promise.resolve({ data: null }));
assert.equal(malformedResponse.status, "unknown", "a malformed successful-shaped response must not be treated as completed");

const main = await readFile(new URL("../src/main.tsx", import.meta.url), "utf8");
const componentStart = main.lastIndexOf("function InsurancePoliciesSection(");
const componentEnd = main.indexOf("\nconst styles =", componentStart);
assert.ok(componentStart >= 0 && componentEnd > componentStart, "active inline insurance component must exist");
const component = main.slice(componentStart, componentEnd);
const saveStart = component.indexOf("const savePolicy = async () => {");
const deleteStart = component.indexOf("const deletePolicy = async (policy: CondominiumInsurancePolicy) => {");
assert.ok(saveStart >= 0 && deleteStart > saveStart, "save and delete handlers must exist");
const save = component.slice(saveStart, deleteStart);
const deletion = component.slice(deleteStart);

assert.match(main, /import \{ getInsurancePolicyRequestFailureMessage, runInsurancePolicyRequest \} from ["']\.\/lib\/insurancePolicyMutationRequest\.mjs["']/);
assert.match(save, /const condominiumOutcome = await runInsurancePolicyRequest\(\(\) => supabase[\s\S]*?\.maybeSingle\(\)\)/);
assert.match(save, /getInsurancePolicyRequestFailureMessage\(condominiumOutcome, "lookup"\)/);
assert.match(save, /const insertOutcome = await runInsurancePolicyRequest\(\(\) => supabase[\s\S]*?\.insert\(payload\)\)/);
assert.match(save, /getInsurancePolicyRequestFailureMessage\(insertOutcome, "create"\)/);
assert.match(save, /if \(insertOutcome\.status !== "completed"\)/);
assert.match(deletion, /const condominiumOutcome = await runInsurancePolicyRequest\(\(\) => supabase[\s\S]*?\.maybeSingle\(\)\)/);
assert.match(deletion, /getInsurancePolicyRequestFailureMessage\(condominiumOutcome, "lookup"\)/);
assert.doesNotMatch(save, /const \{ error: insertError \} = await supabase[\s\S]*?\.insert\(payload\)/);
assert.doesNotMatch(save, /const \{ data: condominium, error: condominiumError \} = await supabase[\s\S]*?\.maybeSingle\(\)/);

const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.equal(
  (packageJson.scripts.test.match(/test-insurance-policy-mutation-transport-outcomes\.mjs/g) || []).length,
  1,
  "transport-outcome regression must be registered exactly once in npm test",
);

console.log("Insurance policy rejected-transport and uncertain-insert runtime regression: PASS");
