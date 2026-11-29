import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  createMemberSavePartialError,
  resolveUniquePortalAccessId,
  runMemberPortalAccessSync,
} from "../src/lib/memberSavePortalSyncOutcome.mjs";

const success = await runMemberPortalAccessSync(async () => ({ data: { id: "portal-access-1" }, error: null }));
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

const zeroRow = await runMemberPortalAccessSync(async () => ({ data: null, error: null }));
assert.equal(zeroRow.status, "unknown");
assert.match(zeroRow.error.message, /non ha restituito la riga prevista/);

const emptyRows = await runMemberPortalAccessSync(async () => ({ data: [], error: null }));
assert.equal(emptyRows.status, "unknown");

const malformedRow = await runMemberPortalAccessSync(async () => ({ data: {}, error: null }));
assert.equal(malformedRow.status, "unknown");

assert.equal(resolveUniquePortalAccessId([{ id: "portal-access-1" }]), "portal-access-1");
assert.equal(resolveUniquePortalAccessId([{ id: 42 }]), 42);
assert.throws(() => resolveUniquePortalAccessId([]), /Nessun accesso Portale/);
assert.equal(resolveUniquePortalAccessId([], { allowMissing: true }), null, "an unlinked resident without an existing Portal row must remain a no-op");
assert.throws(() => resolveUniquePortalAccessId([{ id: "one" }, { id: "two" }]), /Corrispondenza ambigua/);
assert.throws(() => resolveUniquePortalAccessId([{ id: null }]), /Identificativo.*non valido/);
assert.throws(() => resolveUniquePortalAccessId(null), /Elenco.*non verificabile/);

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
  /import \{ createMemberSavePartialError, resolveUniquePortalAccessId, runMemberPortalAccessSync \} from "\.\/memberSavePortalSyncOutcome\.mjs";/,
);
const saveStart = backend.indexOf("export async function saveCondominiumMember(");
const saveEnd = backend.indexOf("export async function previewCondominiumMemberTransfer(", saveStart);
assert.ok(saveStart >= 0 && saveEnd > saveStart, "active member-save function must be located");
const saveSource = backend.slice(saveStart, saveEnd);
const atomicSave = saveSource.indexOf('.rpc("save_condominium_member_with_owner_sync"');
const atomicConfirmation = saveSource.indexOf("if (!atomicResult?.member_id", atomicSave);
const portalLookup = saveSource.indexOf('supabase.from("portal_access").select("id, permissions")');
const portalLimit = saveSource.indexOf(".limit(2)", portalLookup);
const portalResolve = saveSource.indexOf("resolveUniquePortalAccessId(portalTargetResult?.data, { allowMissing: !previousUserId })", portalLimit);
const portalMissingGuard = saveSource.indexOf("if (portalAccessId !== null)", portalResolve);
const portalOutcome = saveSource.indexOf("runMemberPortalAccessSync(() => {", portalMissingGuard);
const portalUpdate = saveSource.indexOf('supabase.from("portal_access").update({', portalOutcome);
const portalUpdateById = saveSource.indexOf('.eq("id", portalAccessId)', portalUpdate);
const portalUpdateUserGuard = saveSource.indexOf('.eq("user_id", previousUserId)', portalUpdateById);
const portalUpdateFallbackGuard = saveSource.indexOf('.ilike("email", previousEmail)', portalUpdateById);
const portalUpdateSelect = saveSource.indexOf('.select("id")', portalUpdateById);
const portalUpdateSingle = saveSource.indexOf(".maybeSingle()", portalUpdateSelect);
const partialThrow = saveSource.indexOf("throw createMemberSavePartialError(portalSyncOutcome", portalOutcome);
const returnData = saveSource.indexOf("return data;", partialThrow);
assert.ok(atomicSave >= 0 && atomicConfirmation > atomicSave, "member and owner-reference RPC must be confirmed first");
assert.ok(portalLookup > atomicConfirmation, "Portal target lookup must follow the committed atomic save");
assert.ok(portalLimit > portalLookup, "Portal target lookup must cap results at two to detect ambiguity");
assert.ok(portalResolve > portalLimit, "Portal target cardinality must be checked before update");
assert.ok(portalMissingGuard > portalResolve, "an absent Portal row is a no-op only when no previous Auth user is linked");
assert.ok(portalOutcome > portalMissingGuard, "Portal update must use the outcome wrapper only when a target exists");
assert.ok(portalUpdate > portalOutcome, "Portal update must occur inside the outcome wrapper");
assert.ok(portalUpdateById > portalUpdate, "Portal update must target the resolved primary key");
assert.ok(portalUpdateUserGuard > portalUpdateById && portalUpdateUserGuard < portalUpdateSelect,
  "Portal update must retain the previous user identity as an optimistic write predicate");
assert.ok(portalUpdateFallbackGuard > portalUpdateById && portalUpdateFallbackGuard < portalUpdateSelect,
  "email-based Portal update must retain the previous email/name/apartment identity predicates");
assert.ok(portalUpdateSelect > portalUpdateById && portalUpdateSingle > portalUpdateSelect,
  "Portal update must return exactly one affected row");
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

console.log("PASS member Portal sync zero-row and ambiguous-target runtime regression: missing or multiple targets fail closed; update success requires one returned row.");
