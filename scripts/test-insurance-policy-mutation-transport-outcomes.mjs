import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  getInsurancePolicyRequestFailureMessage,
  handleInsurancePolicyCreateFailure,
  runInsurancePolicyMutation,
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

const uncertainCreateEvents = [];
const uncertainCreateResult = await handleInsurancePolicyCreateFailure({
  outcome: rejectedInsert,
  resetForm: () => uncertainCreateEvents.push("form-closed"),
  reloadPolicies: async () => {
    uncertainCreateEvents.push("refresh-start");
    await Promise.resolve();
    uncertainCreateEvents.push("refresh-complete");
  },
  notify: message => uncertainCreateEvents.push(`notify:${message}`),
});
assert.equal(uncertainCreateResult.status, "unknown");
assert.deepEqual(
  uncertainCreateEvents,
  [
    "form-closed",
    "refresh-start",
    "refresh-complete",
    `notify:${getInsurancePolicyRequestFailureMessage(rejectedInsert, "create")}`,
  ],
  "an uncertain insert must close the form, refresh authoritative state, then notify before another attempt",
);

const definiteCreateOutcome = { status: "failed", error: { message: "permission denied" } };
const definiteCreateEvents = [];
const definiteCreateFailure = await handleInsurancePolicyCreateFailure({
  outcome: definiteCreateOutcome,
  resetForm: () => definiteCreateEvents.push("form-closed"),
  reloadPolicies: async () => definiteCreateEvents.push("refresh"),
  notify: message => definiteCreateEvents.push(`notify:${message}`),
});
assert.equal(definiteCreateFailure.status, "failed");
assert.deepEqual(
  definiteCreateEvents,
  [`notify:${getInsurancePolicyRequestFailureMessage(definiteCreateOutcome, "create")}`],
  "a definite database rejection must preserve the form for correction and must not perform an unnecessary refresh",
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

const rejectedUpdate = await runInsurancePolicyMutation(() => Promise.reject(transportError));
assert.equal(rejectedUpdate.status, "unknown");
assert.equal(rejectedUpdate.error, transportError);
assert.match(getInsurancePolicyRequestFailureMessage(rejectedUpdate, "update"), /Esito della modifica non verificabile/);
assert.match(getInsurancePolicyRequestFailureMessage(rejectedUpdate, "update"), /Ricarica l'elenco delle polizze e verifica il risultato prima di riprovare/);

const rejectedDelete = await runInsurancePolicyMutation(() => Promise.reject(transportError));
assert.equal(rejectedDelete.status, "unknown");
assert.equal(rejectedDelete.error, transportError);
assert.match(getInsurancePolicyRequestFailureMessage(rejectedDelete, "delete"), /Esito dell'eliminazione non verificabile/);
assert.match(getInsurancePolicyRequestFailureMessage(rejectedDelete, "delete"), /Ricarica l'elenco delle polizze e verifica il risultato prima di riprovare/);

const successfulUpdate = await runInsurancePolicyMutation(() => Promise.resolve("policy-1"));
assert.equal(successfulUpdate.status, "completed");
assert.equal(successfulUpdate.value, "policy-1");

const malformedMutation = await runInsurancePolicyMutation(() => Promise.resolve(null));
assert.equal(malformedMutation.status, "unknown", "a mutation without a confirmed policy ID must not be treated as completed");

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

assert.match(main, /import \{ getInsurancePolicyRequestFailureMessage, handleInsurancePolicyCreateFailure, runInsurancePolicyMutation, runInsurancePolicyRequest \} from ["']\.\/lib\/insurancePolicyMutationRequest\.mjs["']/);
assert.match(save, /const condominiumOutcome = await runInsurancePolicyRequest\(\(\) => supabase[\s\S]*?\.maybeSingle\(\)\)/);
assert.match(save, /getInsurancePolicyRequestFailureMessage\(condominiumOutcome, "lookup"\)/);
assert.match(save, /const insertOutcome = await runInsurancePolicyRequest\(\(\) => supabase[\s\S]*?\.insert\(payload\)\)/);
assert.match(save, /await handleInsurancePolicyCreateFailure\(\{/);
assert.match(save, /await handleInsurancePolicyCreateFailure\(\{/);
assert.doesNotMatch(save, /alert\(getInsurancePolicyRequestFailureMessage\(insertOutcome, "create"\)\)/, "uncertain insert handling must reconcile state instead of only asking the user to reload");
assert.match(save, /if \(insertOutcome\.status !== "completed"\)/);
assert.match(deletion, /const condominiumOutcome = await runInsurancePolicyRequest\(\(\) => supabase[\s\S]*?\.maybeSingle\(\)\)/);
assert.match(deletion, /getInsurancePolicyRequestFailureMessage\(condominiumOutcome, "lookup"\)/);
assert.doesNotMatch(save, /const \{ error: insertError \} = await supabase[\s\S]*?\.insert\(payload\)/);
assert.doesNotMatch(save, /const \{ data: condominium, error: condominiumError \} = await supabase[\s\S]*?\.maybeSingle\(\)/);

assert.match(save, /const updateOutcome = await runInsurancePolicyMutation\(\(\) => updateInsurancePolicy\(/);
assert.match(save, /getInsurancePolicyRequestFailureMessage\(updateOutcome, "update"\)/);
const updateUnknownStart = save.indexOf('if (updateOutcome.status !== "completed") {');
const updateUnknownEnd = save.indexOf("\n      }\n    } else {", updateUnknownStart);
assert.ok(updateUnknownStart >= 0 && updateUnknownEnd > updateUnknownStart, "uncertain update branch must exist");
const updateUnknownBlock = save.slice(updateUnknownStart, updateUnknownEnd);
assert.match(updateUnknownBlock, /resetForm\(\)/, "uncertain updates must close the stale edit form");
assert.match(updateUnknownBlock, /await loadPolicies\(\)/, "uncertain updates must reload authoritative policy state");
assert.match(deletion, /const deleteOutcome = await runInsurancePolicyMutation\(\(\) => deleteInsurancePolicy\(/);
assert.match(deletion, /getInsurancePolicyRequestFailureMessage\(deleteOutcome, "delete"\)/);
const deleteUnknownStart = deletion.indexOf('if (deleteOutcome.status !== "completed") {');
const deleteUnknownEnd = deletion.indexOf("\n    }\n    await loadPolicies();", deleteUnknownStart);
assert.ok(deleteUnknownStart >= 0 && deleteUnknownEnd > deleteUnknownStart, "uncertain delete branch must exist");
const deleteUnknownBlock = deletion.slice(deleteUnknownStart, deleteUnknownEnd);
assert.match(deleteUnknownBlock, /await loadPolicies\(\)/, "uncertain deletes must reload authoritative policy state before retry");
assert.doesNotMatch(save, /try\s*\{\s*await updateInsurancePolicy\(/, "update helper must not remain an unclassified awaited mutation");
assert.doesNotMatch(deletion, /try\s*\{\s*await deleteInsurancePolicy\(/, "delete helper must not remain an unclassified awaited mutation");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.equal(
  (packageJson.scripts.test.match(/test-insurance-policy-mutation-transport-outcomes\.mjs/g) || []).length,
  1,
  "transport-outcome regression must be registered exactly once in npm test",
);

console.log("Insurance policy rejected-transport and uncertain create/update/delete mutation outcomes runtime regression: PASS");
