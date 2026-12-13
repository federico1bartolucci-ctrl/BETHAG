import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createTransferHistoryScopeState, getVisibleTransferHistoryRows } from "../src/lib/memberTransferHistoryScope.mjs";

const oldRows = [{ id: "transfer-condo-a" }];
const oldState = createTransferHistoryScopeState("workspace-1:condo-a", oldRows);
assert.deepEqual(getVisibleTransferHistoryRows(oldState, "workspace-1:condo-b"), []);
assert.deepEqual(getVisibleTransferHistoryRows(oldState, "workspace-1:condo-a"), oldRows);
const loadingState = createTransferHistoryScopeState("workspace-1:condo-b");
assert.deepEqual(getVisibleTransferHistoryRows(loadingState, "workspace-1:condo-b"), []);
assert.deepEqual(getVisibleTransferHistoryRows({ scopeKey: "workspace-1:condo-b", rows: null }, "workspace-1:condo-b"), []);

const source = await readFile(new URL("../src/MemberTransferPanel.tsx", import.meta.url), "utf8");
assert.match(source, /getVisibleTransferHistoryRows\(transferHistoryState, transferHistoryScopeKey\)/);
const loaderStart = source.indexOf("async function loadCondominiumTransferRows");
const loaderEnd = source.indexOf("function memberRole", loaderStart);
assert.ok(loaderStart >= 0 && loaderEnd > loaderStart);
const loader = source.slice(loaderStart, loaderEnd);
assert.match(loader, /offset \+= 1000/);
assert.match(loader, /\.order\("transfer_date", \{ ascending: false \}\)[\s\S]*\.order\("id", \{ ascending: true \}\)/);
assert.match(loader, /\.range\(offset, offset \+ 999\)/);
assert.match(source, /loadCondominiumTransferRows\(workspaceId, condominiumId\)/);

const loadRowsStart = source.indexOf("const loadRows = useCallback");
const loadRowsEnd = source.indexOf("function clearSnapshot", loadRowsStart);
assert.ok(loadRowsStart >= 0 && loadRowsEnd > loadRowsStart);
const loadRows = source.slice(loadRowsStart, loadRowsEnd);
assert.match(loadRows, /snapshotScopeRef\.current !== transferHistoryScopeKey/,
  "an explicit reload must ignore a late response from a previous scope");

const effectStart = source.indexOf("useEffect(() => {", source.indexOf("function clearSnapshot"));
const effectEnd = source.indexOf("async function makePreviewFor", effectStart);
assert.ok(effectStart >= 0 && effectEnd > effectStart);
const effect = source.slice(effectStart, effectEnd);
const resetIndex = effect.indexOf("setTransferHistoryState(createTransferHistoryScopeState(transferHistoryScopeKey))");
const loaderIndex = effect.indexOf("loadCondominiumTransferRows(workspaceId, condominiumId)");
assert.ok(resetIndex >= 0 && loaderIndex > resetIndex);
assert.match(effect, /snapshotScopeRef\.current !== transferHistoryScopeKey/);
console.log("Member-transfer history pagination and scope-isolation regression: PASS");
