import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  createMemberSavePartialError,
  runMemberPortalAccessSync,
} from "../src/lib/memberSavePortalSyncOutcome.mjs";

const success = await runMemberPortalAccessSync(async () => ({ data: [], error: null }));
assert.deepEqual(success, { status: "completed" });

const databaseError = new Error("permission denied");
const failed = await runMemberPortalAccessSync(async () => ({ data: null, error: databaseError }));
assert.equal(failed.status, "failed");
assert.equal(failed.error, databaseError);

const transportError = new Error("connection reset");
const unknown = await runMemberPortalAccessSync(async () => {
  throw transportError;
});
assert.equal(unknown.status, "unknown");
assert.equal(unknown.error, transportError);

const failedError = createMemberSavePartialError(failed, "unit-123");
assert.equal(failedError.name, "CondominiumMemberPartialSaveError");
assert.equal(failedError.code, "CONDOMINIUM_MEMBER_PARTIAL_SAVE");
assert.equal(failedError.failureStage, "portal_access_sync");
assert.equal(failedError.memberAndOwnerReferences, "confirmed");
assert.equal(failedError.portalAccessSync, "failed");
assert.equal(failedError.savedUnitId, "unit-123");
assert.equal(failedError.cause, databaseError);
assert.match(failedError.message, /condòmino e i riferimenti di proprietà sono stati salvati/);
assert.match(failedError.message, /aggiornamento dell'accesso al Portale è fallito/);

const unknownError = createMemberSavePartialError(unknown);
assert.equal(unknownError.portalAccessSync, "unknown");
assert.equal(unknownError.cause, transportError);
assert.match(unknownError.message, /esito dell'aggiornamento dell'accesso al Portale è incerto/);
assert.throws(() => createMemberSavePartialError({ status: "completed" }), /Esito Portal non valido/);

const [backend, mainSource, packageSource] = await Promise.all([
  readFile("src/lib/bethagBackend.ts", "utf8"),
  readFile("src/main.tsx", "utf8"),
  readFile("package.json", "utf8").then(JSON.parse),
]);
assert.match(
  backend,
  /import \{ createMemberSavePartialError, runMemberPortalAccessSync \} from "\.\/memberSavePortalSyncOutcome\.mjs";/,
);
const saveStart = backend.indexOf("export async function saveCondominiumMember(");
const saveEnd = backend.indexOf("export async function previewCondominiumMemberTransfer(", saveStart);
assert.ok(saveStart >= 0 && saveEnd > saveStart, "active member-save function must be located");
const saveSource = backend.slice(saveStart, saveEnd);
const atomicSave = saveSource.indexOf('.rpc("save_condominium_member_with_owner_sync"');
const atomicConfirmation = saveSource.indexOf("if (!atomicResult?.member_id", atomicSave);
const portalQuery = saveSource.indexOf('supabase\n        .from("portal_access")');
const portalOutcome = saveSource.indexOf("runMemberPortalAccessSync(() => portalQuery)");
const partialThrow = saveSource.indexOf("throw createMemberSavePartialError(portalSyncOutcome");
const returnData = saveSource.indexOf("return data;", partialThrow);
assert.ok(atomicSave >= 0 && atomicConfirmation > atomicSave, "member and owner-reference RPC must be confirmed first");
assert.ok(portalQuery > atomicConfirmation, "Portal synchronization must follow the committed atomic save");
assert.ok(portalOutcome > portalQuery, "Portal update must use the outcome-aware wrapper");
assert.ok(partialThrow > portalOutcome, "failed/uncertain Portal sync must report partial save");
assert.ok(returnData > partialThrow, "successful return must occur only after Portal sync handling");


const uiSaveStart = mainSource.indexOf("const saveCondominiumMember = async");
const uiSaveEnd = mainSource.indexOf("const editCondominiumMember =", uiSaveStart);
assert.ok(uiSaveStart >= 0 && uiSaveEnd > uiSaveStart, "active member-save UI handler must be located");
const uiSaveSource = mainSource.slice(uiSaveStart, uiSaveEnd);
const partialCodePosition = uiSaveSource.indexOf("CONDOMINIUM_MEMBER_PARTIAL_SAVE");
const localMemberUpdatePosition = uiSaveSource.indexOf("setCondominiumMembers(");
const portalGuardPosition = uiSaveSource.indexOf("if (!portalSyncFailed)");
const portalLocalUpdatePosition = uiSaveSource.indexOf("setPortalMembers(", portalGuardPosition);
const partialAlertPosition = uiSaveSource.indexOf("if (partialPortalSyncMessage) alert(partialPortalSyncMessage)");
assert.ok(partialCodePosition >= 0, "UI must recognize the structured partial-save code");
assert.ok(localMemberUpdatePosition > partialCodePosition, "UI must reflect the confirmed member save locally");
assert.ok(portalGuardPosition > localMemberUpdatePosition, "Portal local-state handling must follow the confirmed member update");
assert.ok(portalLocalUpdatePosition > portalGuardPosition, "Portal local state must remain untouched on partial sync failure");
const closeModalPosition = uiSaveSource.indexOf("closeModal();", portalLocalUpdatePosition);
assert.ok(closeModalPosition > portalLocalUpdatePosition, "the edit modal must close after reflecting the confirmed member save");
assert.ok(partialAlertPosition > closeModalPosition, "the partial outcome must be shown after the modal is closed");

const command = packageSource.scripts.test;
assert.equal(
  command.split("scripts/test-member-save-partial-portal-sync.mjs").length - 1,
  1,
  "member Portal partial-save regression must be registered exactly once in npm test",
);

console.log("PASS member save partial Portal-sync runtime regression: confirmed atomic member/owner save is distinguished from failed or uncertain post-commit Portal synchronization.");
