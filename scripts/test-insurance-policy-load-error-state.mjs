import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  applyInsurancePoliciesLoadFailure,
  selectVisibleInsurancePolicies,
} from "../src/lib/insurancePolicyLoadState.mjs";
import { selectVisibleInsurancePoliciesForContext } from "../src/lib/insurancePolicyContext.mjs";

// Old rows must disappear immediately when the component's condominium prop changes,
// even before the new effect has completed its cleanup and load.
const oldRows = [{ id: "policy-A", condominium_id: "A" }];
assert.deepEqual(selectVisibleInsurancePolicies({
  policies: oldRows,
  policiesCondominiumId: "A",
  condominiumId: "B",
}), [], "previous condominium rows must never be rendered in the new context");
const currentRows = [{ id: "policy-B", condominium_id: "B" }];
assert.deepEqual(selectVisibleInsurancePolicies({
  policies: currentRows,
  policiesCondominiumId: "B",
  condominiumId: "B",
}), currentRows);

// Active inline component rows must be tagged by workspace as well as legacy condominium ID.
const workspaceRows = [{ id: "policy-workspace-A", condominium_id: 42 }];
assert.deepEqual(selectVisibleInsurancePoliciesForContext({
  policies: workspaceRows,
  policiesWorkspaceId: "workspace-A",
  policiesCondominiumId: 42,
  workspaceId: "workspace-A",
  condominiumId: 42,
}), workspaceRows);
assert.deepEqual(selectVisibleInsurancePoliciesForContext({
  policies: workspaceRows,
  policiesWorkspaceId: "workspace-A",
  policiesCondominiumId: 42,
  workspaceId: "workspace-B",
  condominiumId: 42,
}), [], "old workspace rows must be hidden when another workspace reuses the legacy ID");
assert.deepEqual(selectVisibleInsurancePoliciesForContext({
  policies: workspaceRows,
  policiesWorkspaceId: "workspace-A",
  policiesCondominiumId: 42,
  workspaceId: "workspace-A",
  condominiumId: 43,
}), [], "old condominium rows must be hidden in another condominium");

// A current request failure clears prior rows and displays an actionable error
// associated with the requested condominium.
let policies = oldRows;
let policiesScope = "A";
let error = null;
let errorScope = null;
const applied = applyInsurancePoliciesLoadFailure({
  error: { message: "permission denied" },
  isCurrent: () => true,
  requestedCondominiumId: "B",
  setPolicies: (value) => { policies = value; },
  setPoliciesCondominiumId: (value) => { policiesScope = value; },
  setLoadError: (value) => { error = value; },
  setLoadErrorCondominiumId: (value) => { errorScope = value; },
});
assert.equal(applied, true);
assert.deepEqual(policies, []);
assert.equal(policiesScope, "B");
assert.equal(error, "permission denied");
assert.equal(errorScope, "B");

// A stale failure cannot clear the newer condominium's rows or replace its error.
policies = currentRows;
policiesScope = "B";
error = null;
errorScope = null;
const stale = applyInsurancePoliciesLoadFailure({
  error: new Error("old A request failed"),
  isCurrent: () => false,
  requestedCondominiumId: "A",
  setPolicies: (value) => { policies = value; },
  setPoliciesCondominiumId: (value) => { policiesScope = value; },
  setLoadError: (value) => { error = value; },
  setLoadErrorCondominiumId: (value) => { errorScope = value; },
});
assert.equal(stale, false);
assert.deepEqual(policies, currentRows);
assert.equal(policiesScope, "B");
assert.equal(error, null);
assert.equal(errorScope, null);

// Empty or malformed errors receive a useful fallback.
let fallback = null;
applyInsurancePoliciesLoadFailure({
  error: {},
  isCurrent: () => true,
  requestedCondominiumId: "C",
  setPolicies: () => {},
  setPoliciesCondominiumId: () => {},
  setLoadError: (value) => { fallback = value; },
  setLoadErrorCondominiumId: () => {},
});
assert.equal(fallback, "Impossibile caricare le polizze assicurative. Riprova.");

// The active inline and standalone components both scope visible rows and surface failures.
const main = await readFile(new URL("../src/main.tsx", import.meta.url), "utf8");
const activeStart = main.lastIndexOf("function InsurancePoliciesSection(");
assert.ok(activeStart >= 0, "active inline InsurancePoliciesSection exists");
const active = main.slice(activeStart, activeStart + 18000);
assert.match(main, /import \{ applyInsurancePoliciesLoadFailure \} from ["']\.\/lib\/insurancePolicyLoadState\.mjs["']/);
assert.match(main, /import \{ isInsurancePolicyContextCurrent, selectVisibleInsurancePoliciesForContext \} from ["']\.\/lib\/insurancePolicyContext\.mjs["']/);
assert.match(active, /const \[policiesCondominiumId, setPoliciesCondominiumId\]/);
assert.match(active, /const \[loadError, setLoadError\]/);
assert.match(active, /const visiblePolicies = selectVisibleInsurancePoliciesForContext/);
assert.match(active, /const \[policiesWorkspaceId, setPoliciesWorkspaceId\]/);
assert.match(active, /const \[loadErrorWorkspaceId, setLoadErrorWorkspaceId\]/);
assert.match(active, /loadErrorWorkspaceId === workspaceId && loadErrorCondominiumId === condominiumId/);
assert.match(active, /applyInsurancePoliciesLoadFailure\(/);
assert.match(active, /role="alert"/);
assert.match(active, /visiblePolicies\.map\(/);

const standalone = await readFile(new URL("../src/InsurancePoliciesSection.tsx", import.meta.url), "utf8");
assert.match(standalone, /selectVisibleInsurancePolicies/);
assert.match(standalone, /policiesCondominiumId/);
assert.match(standalone, /applyInsurancePoliciesLoadFailure\(/);
assert.match(standalone, /visiblePolicies\.map\(/);
assert.match(standalone, /error &&/);

const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.match(packageJson.scripts.test, /test-insurance-policy-load-error-state\.mjs/);
console.log("Insurance policy load-error and stale-scope regression: PASS");
