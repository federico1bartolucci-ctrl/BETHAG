import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { validateInsurancePolicyForm } from "../src/lib/insurancePolicyValidation.mjs";
import { isInsurancePolicyContextCurrent, selectVisibleInsurancePoliciesForContext } from "../src/lib/insurancePolicyContext.mjs";

const valid = {
  company_name: "Compagnia Alfa",
  policy_number: "POL-2026-01",
  start_date: "2026-01-01",
  end_date: "2026-12-31",
  premium: "1250.50",
  deductible: "250",
};

assert.equal(validateInsurancePolicyForm(valid), null);
assert.equal(
  validateInsurancePolicyForm({ ...valid, start_date: "2027-01-01", end_date: "2026-12-31" }),
  "La scadenza della polizza non può precedere la decorrenza.",
);
assert.equal(
  validateInsurancePolicyForm({ ...valid, start_date: "2026-02-29" }),
  "Data di decorrenza non valida.",
);
assert.equal(
  validateInsurancePolicyForm({ ...valid, end_date: "2026-04-31" }),
  "Data di scadenza non valida.",
);
assert.equal(
  validateInsurancePolicyForm({ ...valid, premium: "-0.01" }),
  "Il premio deve essere un importo finito e non negativo.",
);
assert.equal(
  validateInsurancePolicyForm({ ...valid, deductible: "Infinity" }),
  "La franchigia deve essere un importo finito e non negativo.",
);
assert.equal(
  validateInsurancePolicyForm({ ...valid, start_date: "", end_date: "", premium: "", deductible: "" }),
  null,
);

const sameLegacyIdPolicies = [{ id: "policy-a", workspace_id: "workspace-a", condominium_id: "db-condo-a" }];
assert.equal(isInsurancePolicyContextCurrent({ workspaceId: "workspace-a", condominiumId: 42 }, { workspaceId: "workspace-a", condominiumId: 42 }), true);
assert.equal(isInsurancePolicyContextCurrent({ workspaceId: "workspace-a", condominiumId: 42 }, { workspaceId: "workspace-b", condominiumId: 42 }), false, "workspace switch with a reused legacy ID must invalidate the old context");
assert.equal(isInsurancePolicyContextCurrent({ workspaceId: "workspace-a", condominiumId: 42 }, { workspaceId: "workspace-a", condominiumId: 43 }), false, "condominium switch must invalidate the old context");
assert.equal(isInsurancePolicyContextCurrent({ workspaceId: null, condominiumId: 42 }, { workspaceId: null, condominiumId: 42 }), false, "missing workspace context must fail closed");
assert.deepEqual(selectVisibleInsurancePoliciesForContext({ policies: sameLegacyIdPolicies, policiesWorkspaceId: "workspace-a", policiesCondominiumId: 42, workspaceId: "workspace-a", condominiumId: 42 }), sameLegacyIdPolicies);
assert.deepEqual(selectVisibleInsurancePoliciesForContext({ policies: sameLegacyIdPolicies, policiesWorkspaceId: "workspace-a", policiesCondominiumId: 42, workspaceId: "workspace-b", condominiumId: 42 }), [], "policies from another workspace must be hidden even when legacy IDs match");
assert.deepEqual(selectVisibleInsurancePoliciesForContext({ policies: sameLegacyIdPolicies, policiesWorkspaceId: "workspace-a", policiesCondominiumId: 42, workspaceId: "workspace-a", condominiumId: 43 }), [], "policies from another condominium must be hidden");

const main = await readFile(new URL("../src/main.tsx", import.meta.url), "utf8");
const componentStart = main.lastIndexOf("function InsurancePoliciesSection(");
assert.ok(componentStart >= 0, "active inline insurance component must exist");
const saveStart = main.indexOf("const savePolicy = async () => {", componentStart);
const componentEnd = main.indexOf("\nconst styles =", componentStart);
assert.ok(componentEnd > componentStart, "active inline insurance component boundary must exist");
const component = main.slice(componentStart, componentEnd);
assert.match(main, /import \{ isInsurancePolicyContextCurrent, selectVisibleInsurancePoliciesForContext \} from ["\x27]\.\/lib\/insurancePolicyContext\.mjs["\x27]/);
assert.match(component, /function InsurancePoliciesSection\(\{ workspaceId, condominiumId, isAdministrator \}/);
assert.match(component, /selectVisibleInsurancePoliciesForContext\(/);
assert.match(component, /const currentWorkspaceIdRef = useRef\(workspaceId\)/);
assert.match(component, /currentWorkspaceIdRef\.current === workspaceId[\s\S]*currentCondominiumIdRef\.current === condominiumId/);
assert.match(component, /\}, \[workspaceId, condominiumId\]\);/);
assert.doesNotMatch(component, /getActiveWorkspaceId\(\)/, "active component must use the captured workspace prop");
assert.match(component, /\.eq\("workspace_id", workspaceId\)[\s\S]*\.eq\("legacy_id", condominiumId\)/);
assert.match(component, /\.eq\("workspace_id", workspaceId\)[\s\S]*\.eq\("condominium_id", condominium\.id\)/);
assert.match(component, /loadErrorWorkspaceId === workspaceId && loadErrorCondominiumId === condominiumId/);
assert.match(component, /isEditingCurrentContext/);
assert.match(component, /if \(!workspaceId \|\| !isCurrentContext\(\) \|\| !isEditingCurrentContext\)/);
assert.match(main, /<InsurancePoliciesSection workspaceId=\{workspaceId\} condominiumId=\{item\.id\}/);
const editStart = main.indexOf("const editPolicy =", saveStart);
assert.ok(saveStart > componentStart && editStart > saveStart, "active save handler must exist");
const save = main.slice(saveStart, editStart);
assert.match(main, /import \{ validateInsurancePolicyForm \} from ["']\.\/lib\/insurancePolicyValidation\.mjs["']/);
assert.match(save, /const validationError = validateInsurancePolicyForm\(form\)/);
const validationAt = save.indexOf("validateInsurancePolicyForm(form)");
assert.ok(validationAt >= 0);
for (const persistence of ['.insert(payload)', 'updateInsurancePolicy(']) {
  const persistenceAt = save.indexOf(persistence);
  assert.ok(persistenceAt > validationAt, `${persistence} must remain after validation`);
}
assert.doesNotMatch(save, /getActiveWorkspaceId\(\)/, "save must use the captured workspace prop");
assert.ok(validationAt < save.indexOf('.from("condominiums")'), "invalid input must be rejected before scoped condominium lookup");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.equal(
  (packageJson.scripts.test.match(/test-active-insurance-policy-date-validation\.mjs/g) || []).length,
  1,
  "active-component regression must be registered exactly once in npm test",
);
console.log("Active insurance policy date/amount validation and workspace-context isolation regression: PASS");
