import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildResidentInviteFailureState } from "../supabase/functions/_shared/resident-invite-failure-state.js";

const noSideEffects = buildResidentInviteFailureState({
  failureStage: "workspace_admin_check",
});
assert.deepEqual(noSideEffects, {
  failureStage: "workspace_admin_check",
  invitationOutcome: "not_attempted",
  memberLinkOutcome: "not_attempted",
  profileOutcome: "not_attempted",
  portalAccessOutcome: "not_attempted",
  requiresReconciliation: false,
});

const invitedButStale = buildResidentInviteFailureState({
  failureStage: "member_link",
  invitationAttempted: true,
  invitationSent: true,
  memberLinkAttempted: true,
  memberLinkNotApplied: true,
});
assert.deepEqual(invitedButStale, {
  failureStage: "member_link",
  invitationOutcome: "sent",
  memberLinkOutcome: "not_applied",
  profileOutcome: "not_attempted",
  portalAccessOutcome: "not_attempted",
  requiresReconciliation: true,
});

const memberLinkedProfileLookupFailed = buildResidentInviteFailureState({
  failureStage: "profile_lookup",
  invitationSent: true,
  memberLinkAttempted: true,
  memberLinked: true,
});
assert.equal(memberLinkedProfileLookupFailed.memberLinkOutcome, "confirmed");
assert.equal(memberLinkedProfileLookupFailed.profileOutcome, "not_attempted");
assert.equal(memberLinkedProfileLookupFailed.portalAccessOutcome, "not_attempted");
assert.equal(memberLinkedProfileLookupFailed.requiresReconciliation, true);

const profileWriteOutcomeUnknown = buildResidentInviteFailureState({
  failureStage: "profile_write",
  memberLinked: true,
  profileWriteAttempted: true,
});
assert.equal(profileWriteOutcomeUnknown.profileOutcome, "unknown");
assert.equal(profileWriteOutcomeUnknown.requiresReconciliation, true);

const portalWriteOutcomeUnknown = buildResidentInviteFailureState({
  failureStage: "portal_access_write",
  invitationSent: true,
  memberLinked: true,
  profileWriteAttempted: true,
  profilePersisted: true,
  portalWriteAttempted: true,
});
assert.equal(portalWriteOutcomeUnknown.profileOutcome, "confirmed");
assert.equal(portalWriteOutcomeUnknown.portalAccessOutcome, "unknown");
assert.equal(portalWriteOutcomeUnknown.requiresReconciliation, true);

const metadataFailureAfterPortalCommit = buildResidentInviteFailureState({
  failureStage: "auth_metadata_update",
  invitationSent: true,
  memberLinked: true,
  profileWriteAttempted: true,
  profilePersisted: true,
  portalWriteAttempted: true,
  portalAccessPersisted: true,
});
assert.equal(metadataFailureAfterPortalCommit.portalAccessOutcome, "confirmed");
assert.equal(metadataFailureAfterPortalCommit.requiresReconciliation, true);

const existingAuthAccountWithoutWrites = buildResidentInviteFailureState({
  failureStage: "member_link",
  invitationAttempted: true,
  existingAuthUserResolved: true,
  memberLinkAttempted: true,
  memberLinkNotApplied: true,
});
assert.equal(existingAuthAccountWithoutWrites.invitationOutcome, "existing_account");
assert.equal(existingAuthAccountWithoutWrites.requiresReconciliation, false);

const rejectedInvite = buildResidentInviteFailureState({
  failureStage: "auth_invitation",
  invitationAttempted: true,
  invitationRejected: true,
});
assert.equal(rejectedInvite.invitationOutcome, "rejected");
assert.equal(rejectedInvite.requiresReconciliation, false);

const ambiguousInvite = buildResidentInviteFailureState({
  failureStage: "auth_invitation",
  invitationAttempted: true,
});
assert.equal(ambiguousInvite.invitationOutcome, "unknown");
assert.equal(ambiguousInvite.requiresReconciliation, true);

console.log("PASS resident invite failure-state runtime: sent, rejected, existing, confirmed, not-applied and ambiguous write outcomes are distinguished.");

const edgeSource = await readFile(
  new URL("../supabase/functions/bethag-invite-resident/index.ts", import.meta.url),
  "utf8",
);
const packageSource = await readFile(
  new URL("../package.json", import.meta.url),
  "utf8",
);

assert.match(
  edgeSource,
  /import \{ buildResidentInviteFailureState \} from "\.\.\/_shared\/resident-invite-failure-state\.js";/,
  "the active resident invitation Edge Function must use the failure-state helper",
);

const memberLinkAttempt = edgeSource.indexOf("memberLinkAttempted = true;");
const memberLinkCall = edgeSource.indexOf("await linkResidentMemberIfUnchanged(adminClient, member, targetUserId)");
const memberLinkedConfirmed = edgeSource.indexOf("memberLinked = true;", memberLinkCall);
assert.ok(memberLinkAttempt >= 0 && memberLinkCall > memberLinkAttempt, "member link attempt must be tracked before the write");
assert.ok(memberLinkedConfirmed > memberLinkCall, "member link must be confirmed only after a non-empty returned row");

const profileAttempt = edgeSource.indexOf("profileWriteAttempted = true;");
const profileUpsert = edgeSource.indexOf('.from("profiles")', profileAttempt);
const profileConfirmed = edgeSource.indexOf("profilePersisted = true;", profileUpsert);
assert.ok(profileAttempt >= 0 && profileUpsert > profileAttempt, "profile write attempt must be tracked before upsert");
assert.ok(profileConfirmed > profileUpsert, "profile persistence must be confirmed only after the write succeeds");

const portalAttempt = edgeSource.indexOf("portalWriteAttempted = true;");
const portalUpsert = edgeSource.indexOf('.from("portal_access")', portalAttempt);
const portalConfirmed = edgeSource.indexOf("portalAccessPersisted = true;", portalUpsert);
assert.ok(portalAttempt >= 0 && portalUpsert > portalAttempt, "portal write attempt must be tracked before upsert");
assert.ok(portalConfirmed > portalUpsert, "portal access must be confirmed only after the write succeeds");
assert.match(edgeSource, /portalAccessPersisted = true;\s*failureStage = "portal_access_persisted";/);

const catchStart = edgeSource.lastIndexOf("} catch (error) {");
const catchBlock = edgeSource.slice(catchStart);
assert.match(catchBlock, /buildResidentInviteFailureState\(/);
assert.match(catchBlock, /RESIDENT_INVITE_PARTIAL_FAILURE/);
assert.match(catchBlock, /failureState\.requiresReconciliation/);
assert.match(catchBlock, /\.\.\.failureState/);

const staleBlockStart = edgeSource.indexOf("if (!linkedMember?.length)");
const staleBlockEnd = edgeSource.indexOf("memberLinked = true;", staleBlockStart);
const staleBlock = edgeSource.slice(staleBlockStart, staleBlockEnd);
assert.match(staleBlock, /buildResidentInviteFailureState\(/);
assert.match(staleBlock, /RESIDENT_INVITE_STALE_SNAPSHOT/);
assert.match(staleBlock, /invitationSent: invited/);
assert.match(staleBlock, /\.\.\.failureState/);
assert.match(catchBlock, /invitationSent: invited/);

const testCommand = packageSource.match(/"test":\s*"([^"]+)"/)?.[1] || "";
assert.equal(
  testCommand.split("scripts/test-resident-invite-partial-write-state.mjs").length - 1,
  1,
  "the resident invitation partial-write regression must be registered exactly once in npm test",
);

console.log("PASS resident invite source wiring: link, profile and portal write outcomes are tracked and partial failures are returned for reconciliation.");
