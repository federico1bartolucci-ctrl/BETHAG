import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createLatestRequestGuard } from "../src/lib/latestRequestGuard.mjs";
import {
  applyAccountingSettingsSnapshot,
  createAccountingLoadScopeKey,
  runLatestAccountingLoad,
} from "../src/lib/accountingLoadGuard.mjs";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function stateHarness() {
  return {
    loading: false,
    error: "previous error",
    loadedScope: "",
    applied: [],
    setLoading(value) { this.loading = value; },
    setError(value) { this.error = value; },
    setLoadedScope(value) { this.loadedScope = value; },
  };
}

assert.equal(
  createAccountingLoadScopeKey("workspace-a", 12),
  createAccountingLoadScopeKey("workspace-a", "12"),
  "numeric and string condominium IDs must identify the same selected scope",
);
assert.notEqual(
  createAccountingLoadScopeKey("workspace-a", 12),
  createAccountingLoadScopeKey("workspace-b", 12),
  "workspace changes must invalidate the loaded scope",
);
assert.notEqual(
  createAccountingLoadScopeKey("workspace-a", 12),
  createAccountingLoadScopeKey("workspace-a", 13),
  "condominium changes must invalidate the loaded scope",
);

// The old unguarded pattern applied both results in completion order, so the
// older workspace won when it completed last.
{
  const older = deferred();
  const newer = deferred();
  const applied = [];
  const olderRun = older.promise.then((snapshot) => applied.push(snapshot.workspace));
  const newerRun = newer.promise.then((snapshot) => applied.push(snapshot.workspace));
  newer.resolve({ workspace: "workspace-b" });
  await newerRun;
  older.resolve({ workspace: "workspace-a" });
  await olderRun;
  assert.deepEqual(applied, ["workspace-b", "workspace-a"]);
  assert.equal(applied.at(-1), "workspace-a", "baseline must reproduce stale workspace overwrite");
}

// Reproduce two workspace loads completing out of order. The older response
// must not overwrite the newer workspace or clear its loading state.
{
  const guard = createLatestRequestGuard();
  const state = stateHarness();
  const older = deferred();
  const newer = deferred();
  let currentContext = "workspace-a";

  const olderRun = runLatestAccountingLoad({
    guard,
    isContextCurrent: () => currentContext === "workspace-a",
    scopeKey: "workspace-a",
    load: () => older.promise,
    apply: (snapshot) => state.applied.push(snapshot.workspace),
    setLoading: state.setLoading.bind(state),
    setError: state.setError.bind(state),
    setLoadedScope: state.setLoadedScope.bind(state),
  });

  currentContext = "workspace-b";
  const newerRun = runLatestAccountingLoad({
    guard,
    isContextCurrent: () => currentContext === "workspace-b",
    scopeKey: "workspace-b",
    load: () => newer.promise,
    apply: (snapshot) => state.applied.push(snapshot.workspace),
    setLoading: state.setLoading.bind(state),
    setError: state.setError.bind(state),
    setLoadedScope: state.setLoadedScope.bind(state),
  });

  older.resolve({ workspace: "workspace-a" });
  assert.deepEqual(await olderRun, { status: "stale", applied: false });
  assert.deepEqual(state.applied, [], "the stale workspace must not be applied");
  assert.equal(state.loading, true, "the stale finally block must not clear the newer request's loading state");

  newer.resolve({ workspace: "workspace-b" });
  assert.deepEqual(await newerRun, { status: "applied", applied: true });
  assert.deepEqual(state.applied, ["workspace-b"]);
  assert.equal(state.loadedScope, "workspace-b");
  assert.equal(state.error, "");
  assert.equal(state.loading, false);
}

// A stale failure must not replace the current workspace's error or clear its
// successfully loaded scope.
{
  const guard = createLatestRequestGuard();
  const state = stateHarness();
  const older = deferred();
  const newer = deferred();
  let currentContext = "workspace-a";

  const olderRun = runLatestAccountingLoad({
    guard,
    isContextCurrent: () => currentContext === "workspace-a",
    scopeKey: "workspace-a",
    load: () => older.promise,
    apply: (snapshot) => state.applied.push(snapshot.workspace),
    setLoading: state.setLoading.bind(state),
    setError: state.setError.bind(state),
    setLoadedScope: state.setLoadedScope.bind(state),
  });

  currentContext = "workspace-b";
  const newerRun = runLatestAccountingLoad({
    guard,
    isContextCurrent: () => currentContext === "workspace-b",
    scopeKey: "workspace-b",
    load: () => newer.promise,
    apply: (snapshot) => state.applied.push(snapshot.workspace),
    setLoading: state.setLoading.bind(state),
    setError: state.setError.bind(state),
    setLoadedScope: state.setLoadedScope.bind(state),
  });

  newer.resolve({ workspace: "workspace-b" });
  await newerRun;
  older.reject(new Error("stale workspace-a failure"));
  assert.deepEqual(await olderRun, { status: "stale", applied: false });
  assert.equal(state.error, "");
  assert.equal(state.loadedScope, "workspace-b");
  assert.deepEqual(state.applied, ["workspace-b"]);
}

// A context switch without a replacement request still discards the old
// result. Effect cleanup also invalidates a request after unmount.
for (const invalidate of [false, true]) {
  const guard = createLatestRequestGuard();
  const state = stateHarness();
  const pending = deferred();
  let currentContext = "workspace-a";
  const run = runLatestAccountingLoad({
    guard,
    isContextCurrent: () => currentContext === "workspace-a",
    scopeKey: "workspace-a",
    load: () => pending.promise,
    apply: (snapshot) => state.applied.push(snapshot.workspace),
    setLoading: state.setLoading.bind(state),
    setError: state.setError.bind(state),
    setLoadedScope: state.setLoadedScope.bind(state),
  });
  if (invalidate) guard.invalidate();
  else currentContext = "workspace-b";
  pending.resolve({ workspace: "workspace-a" });
  assert.deepEqual(await run, { status: "stale", applied: false });
  assert.deepEqual(state.applied, []);
  assert.equal(state.loadedScope, "");
}

// A condominium with no settings row must not inherit the previous
// condominium's settings or form values.
{
  let settings = { id: "settings-a", condominium_id: "condo-a" };
  let form = { accounting_start_date: "2025-02-01", ordinary_installment_count: 6 };
  const setSettings = (value) => { settings = value; };
  const setForm = (value) => { form = value; };

  const loaded = applyAccountingSettingsSnapshot({
    rows: [{
      id: "settings-a",
      condominium_id: "condo-a",
      accounting_start_date: "2025-02-01",
      accounting_end_date: "2025-12-31",
      ordinary_installment_count: 6,
      ordinary_due_dates: ["2025-02-28", "2025-04-30"],
      extraordinary_mode: "integrata",
      extraordinary_allow_multi_year: false,
    }],
    condominiumId: "condo-a",
    setSettings,
    setForm,
    year: 2026,
  });
  assert.equal(loaded.found, true);
  assert.equal(settings.id, "settings-a");
  assert.equal(form.ordinary_installment_count, 6);
  assert.equal(form.ordinary_due_dates, "2025-02-28, 2025-04-30");

  // Baseline conditional assignment skipped the setter when no row existed,
  // leaving the previous condominium's settings in memory.
  const legacyRows = [];
  const legacyRow = legacyRows.find((row) => row.condominium_id === "condo-b");
  if (legacyRow) settings = legacyRow;
  assert.equal(settings.id, "settings-a", "baseline must reproduce stale settings retention");

  const missing = applyAccountingSettingsSnapshot({
    rows: [],
    condominiumId: "condo-b",
    setSettings,
    setForm,
    year: 2026,
  });
  assert.equal(missing.found, false);
  assert.equal(settings, null);
  assert.deepEqual(form, {
    accounting_start_date: "2026-01-01",
    accounting_end_date: "2026-12-31",
    ordinary_installment_count: 12,
    ordinary_due_dates: "",
    extraordinary_mode: "separata",
    extraordinary_allow_multi_year: true,
  });
}

const source = await readFile(new URL("../src/AccountingPage.tsx", import.meta.url), "utf8");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.match(source, /createLatestRequestGuard/);
assert.match(source, /const loadGuardRef = useRef\(createLatestRequestGuard\(\)\)/);
assert.match(source, /currentWorkspaceIdRef\.current = workspaceId/);
assert.match(source, /currentSelectedCondominiumIdRef\.current = selectedCondominiumId/);
assert.match(source, /runLatestAccountingLoad\(/);
assert.match(source, /return \(\) => \{[\s\S]*loadGuardRef\.current\.invalidate\(\)/);
assert.match(source, /const accountingScopeReady = loadedAccountingScopeKey === accountingScopeKey/);
assert.match(source, /!accountingScopeReady \|\| loading/);
assert.match(source, /accountingScopeReady && \(/);
assert.match(source, /applyAccountingSettingsSnapshot\([\s\S]*rows: settingsResult\.data \?\? \[\][\s\S]*condominiumId: resolvedDbCondominiumId/);
assert.match(source, /return data\?\.id \?\? null/);
assert.doesNotMatch(source, /if \(settingsRow\) \{ setAccountingSettings\(/);
assert.equal(
  packageJson.scripts.test.split("node scripts/test-accounting-stale-workspace-load.mjs").length - 1,
  1,
  "the new runtime regression must be registered exactly once in npm test",
);

console.log("PASS Accounting hydration: older workspace response cannot overwrite the latest scope.");
console.log("PASS Accounting hydration: stale errors and stale finally blocks cannot change current state.");
console.log("PASS Accounting hydration: effect cleanup invalidates outstanding requests.");
console.log("PASS Accounting settings: missing condominium row clears previous settings and resets the form.");
console.log("PASS AccountingPage wiring: scope-tagged rendering, latest-request guard and cleanup are active.");
