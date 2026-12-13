import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  createScopedSnapshotRequestSequence,
  getVisibleMemberTransferSnapshot,
  runScopedMemberTransferSnapshotLoad,
} from "../src/lib/memberTransferSnapshotGuard.mjs";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

let currentScope = JSON.stringify(["workspace-a", "condominium-a"]);
const guard = createScopedSnapshotRequestSequence();
let snapshotState = { scopeKey: currentScope, data: { transfer: { id: "previous-a" } } };
let loading = false;
let error = "";
const applied = [];
let finishes = 0;
let starts = 0;
const callbacks = (scopeKey) => ({
  guard,
  scopeKey,
  getCurrentScope: () => currentScope,
  onStart: () => { starts += 1; loading = true; error = ""; },
  onSuccess: (data) => { snapshotState = { scopeKey, data }; applied.push(data); },
  onError: (value) => { error = value?.message || "failed"; },
  onFinish: () => { finishes += 1; loading = false; },
});

// Reproduce two requests started for condominium A, then complete them after
// the component has switched to condominium B.
const oldSuccess = deferred();
const oldFailure = deferred();
const requestA1 = runScopedMemberTransferSnapshotLoad({
  ...callbacks(currentScope),
  load: () => oldSuccess.promise,
});
const requestA2 = runScopedMemberTransferSnapshotLoad({
  ...callbacks(currentScope),
  load: () => oldFailure.promise,
});
assert.equal(loading, true);
assert.equal(starts, 2);

currentScope = JSON.stringify(["workspace-b", "condominium-b"]);
guard.invalidate();
snapshotState = { scopeKey: "", data: {} };
loading = false;
assert.deepEqual(getVisibleMemberTransferSnapshot(
  { scopeKey: JSON.stringify(["workspace-a", "condominium-a"]), data: { transfer: { id: "old-a" } } },
  currentScope,
), {}, "the previous condominium snapshot must be hidden immediately after scope change");

oldSuccess.resolve({ transfer: { id: "late-a" } });
oldFailure.reject(new Error("late failure from condominium A"));
const [staleSuccess, staleFailure] = await Promise.all([requestA1, requestA2]);
assert.equal(staleSuccess.status, "stale");
assert.equal(staleFailure.status, "stale");
assert.deepEqual(applied, [], "late success must not overwrite the current snapshot");
assert.equal(error, "", "late error must not replace the current scope error");
assert.equal(loading, false, "late finally blocks must not alter current loading state");
assert.equal(finishes, 0, "stale requests must not run the current request's finish callback");

// A confirmation callback captured under A must not start a new snapshot read
// after the component has moved to B.
let staleLoadCalls = 0;
const staleStart = await runScopedMemberTransferSnapshotLoad({
  ...callbacks(JSON.stringify(["workspace-a", "condominium-a"])),
  load: async () => { staleLoadCalls += 1; return { transfer: { id: "wrong-scope" } }; },
});
assert.equal(staleStart.status, "stale");
assert.equal(staleLoadCalls, 0, "a stale confirmation must not fetch a snapshot for the old scope");
assert.equal(starts, 2, "a stale confirmation must not start loading or change current state");

// The current condominium B request must still complete normally.
const current = await runScopedMemberTransferSnapshotLoad({
  ...callbacks(currentScope),
  load: async () => ({ transfer: { id: "current-b" } }),
});
assert.equal(current.status, "applied");
assert.equal(loading, false);
assert.equal(finishes, 1);
assert.deepEqual(getVisibleMemberTransferSnapshot(snapshotState, currentScope), { transfer: { id: "current-b" } });

// A snapshot tagged for B must remain invisible if the user later returns to A
// before a fresh A snapshot has been loaded.
assert.deepEqual(getVisibleMemberTransferSnapshot(snapshotState, JSON.stringify(["workspace-a", "condominium-a"])), {});

// Unmount invalidation must suppress a response even when the scope key itself
// has not changed.
const pendingUnmount = deferred();
const beforeUnmountApplied = applied.length;
const beforeUnmountFinishes = finishes;
const unmountRun = runScopedMemberTransferSnapshotLoad({
  ...callbacks(currentScope),
  load: () => pendingUnmount.promise,
});
guard.invalidate();
loading = false;
pendingUnmount.resolve({ transfer: { id: "after-unmount" } });
const unmountedResult = await unmountRun;
assert.equal(unmountedResult.status, "stale");
assert.equal(applied.length, beforeUnmountApplied, "an unmounted component must not accept a late snapshot");
assert.equal(finishes, beforeUnmountFinishes, "an unmounted request must not run its finish callback");

const source = await readFile(new URL("../src/MemberTransferPanel.tsx", import.meta.url), "utf8");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));

const effectStart = source.indexOf("useEffect(() => {", source.indexOf("const loadRows"));
const effectEnd = source.indexOf("async function makePreviewFor", effectStart);
assert.ok(effectStart >= 0 && effectEnd > effectStart, "scope effect exists");
const scopeEffect = source.slice(effectStart, effectEnd);
assert.match(scopeEffect, /return \(\) => \{ active = false; snapshotRequestSequence\.current\.invalidate\(\); \}/);


assert.match(source, /createScopedSnapshotRequestSequence/);
assert.match(source, /getVisibleMemberTransferSnapshot\(snapshotState, snapshotScopeKey\)/);
assert.match(source, /snapshotScopeRef\.current = snapshotScopeKey/);
assert.match(source, /runScopedMemberTransferSnapshotLoad\(/);
assert.match(source, /getCurrentScope: \(\) => snapshotScopeRef\.current/);
assert.match(source, /clearSnapshot\(\);[\s\S]*let active = true/);
assert.match(source, /disabled=\{busy \|\| snapshotLoading\}/);
const loaderStart = source.indexOf("async function loadSnapshot");
const loaderEnd = source.indexOf("async function closeTransfer", loaderStart);
assert.ok(loaderStart >= 0 && loaderEnd > loaderStart, "snapshot loader must remain present");
const loader = source.slice(loaderStart, loaderEnd);
assert.doesNotMatch(loader, /setBusy\(true\)|setBusy\(false\)/, "snapshot loading must not race with unrelated transfer operations");
assert.match(loader, /onSuccess: \(data\) => setSnapshotState\(\{ scopeKey, data \}\)/);
assert.equal(
  packageJson.scripts.test.split("node scripts/test-member-transfer-snapshot-scope.mjs").length - 1,
  1,
  "the new runtime regression must be registered exactly once in npm test",
);

console.log("PASS member-transfer snapshot: late response from previous condominium is ignored.");
console.log("PASS member-transfer snapshot: stale error and finally callbacks cannot alter current scope.");
console.log("PASS member-transfer snapshot: old confirmation cannot start a snapshot read for the previous scope.");
console.log("PASS member-transfer snapshot: only the current workspace/condominium snapshot is visible.");
console.log("PASS MemberTransferPanel wiring and npm test registration.");
