import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildResidentInviteFailureState } from "../supabase/functions/_shared/resident-invite-failure-state.js";
import { ensureResidentInviteProfile } from "../supabase/functions/_shared/resident-invite-profile.js";
import { PGlite } from "@electric-sql/pglite";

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

const profileLookup = edgeSource.indexOf("await ensureResidentInviteProfile(");
const profileAttempt = edgeSource.indexOf("profileWriteAttempted = true;", profileLookup);
const profileConfirmed = edgeSource.indexOf("profilePersisted = true;", profileLookup);
assert.ok(profileLookup >= 0, "the active resident invitation must use the shared-profile-safe helper");
assert.ok(profileAttempt > profileLookup, "profile insert attempt must be tracked only after the existing-profile lookup");
assert.ok(profileConfirmed > profileAttempt, "profile persistence must be confirmed after the helper succeeds");
assert.doesNotMatch(
  edgeSource,
  /\.from\("profiles"\)\s*\.(?:upsert|update)\(/,
  "a workspace-scoped resident invitation must never update an existing global profile",
);
assert.match(edgeSource, /ensureResidentInviteProfile\([\s\S]*profileWriteAttempted = true;/);
assert.match(edgeSource, /profilePersisted = true;/);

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


function profileAdminClient(db, options = {}) {
  return {
    from(table) {
      assert.equal(table, "profiles");
      let mode = "select";
      let filters = {};
      let payload = null;
      const query = {
        select() { return query; },
        eq(column, value) { filters[column] = value; return query; },
        insert(value) { mode = "insert"; payload = value; return query; },
        async maybeSingle() {
          if (mode === "select") {
            const result = await db.query("SELECT id FROM profiles WHERE id=$1", [filters.id]);
            return { data: result.rows[0] || null, error: null };
          }
          if (mode === "insert") {
            if (options.beforeInsert) await options.beforeInsert(payload, db);
            try {
              const result = await db.query(
                "INSERT INTO profiles(id,full_name,email,role,active) VALUES ($1,$2,$3,$4,$5) RETURNING id",
                [payload.id, payload.full_name, payload.email, payload.role, payload.active],
              );
              return {
                data: options.dropInsertRepresentation ? null : (result.rows[0] || null),
                error: null,
              };
            } catch (error) {
              return { data: null, error: { code: error.code, message: error.message } };
            }
          }
          throw new Error("Unsupported profile query mode");
        },
      };
      return query;
    },
  };
}

const profileDb = new PGlite();
try {
  await profileDb.exec(`
    CREATE TABLE profiles (
      id uuid PRIMARY KEY,
      full_name text NOT NULL,
      email text NOT NULL,
      role text NOT NULL CHECK (role IN ('admin','collaborator','resident','council')),
      active boolean NOT NULL DEFAULT true
    );
    CREATE TABLE workspace_members (
      workspace_id uuid NOT NULL,
      user_id uuid NOT NULL REFERENCES profiles(id),
      role text NOT NULL,
      legacy_id bigint,
      PRIMARY KEY (workspace_id, user_id)
    );
    INSERT INTO profiles(id,full_name,email,role,active)
    VALUES ('00000000-0000-0000-0000-000000000101','Alice Resident','alice@example.test','resident',false);
    INSERT INTO workspace_members(workspace_id,user_id,role,legacy_id)
    VALUES ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000101','resident',71001);
  `);

  // Reproduce the previous resident-invite upsert: a workspace-B invitation
  // rewrites and reactivates the shared profile belonging to workspace A.
  await profileDb.query(
    `INSERT INTO profiles(id,full_name,email,role,active)
     VALUES ($1,$2,$3,'resident',true)
     ON CONFLICT (id) DO UPDATE SET
       full_name=EXCLUDED.full_name,
       email=EXCLUDED.email,
       role=EXCLUDED.role,
       active=EXCLUDED.active`,
    ["00000000-0000-0000-0000-000000000101","Alice B Resident","alice-b@example.test"],
  );
  const oldProfile = await profileDb.query(
    "SELECT full_name,email,role,active FROM profiles WHERE id=$1",
    ["00000000-0000-0000-0000-000000000101"],
  );
  assert.deepEqual(oldProfile.rows[0], {
    full_name:"Alice B Resident",
    email:"alice-b@example.test",
    role:"resident",
    active:true,
  });
  console.log("PASS baseline reproduction: resident invitation overwrites and reactivates a shared profile from another workspace.");

  await profileDb.query(
    "UPDATE profiles SET full_name='Alice Resident',email='alice@example.test',role='resident',active=false WHERE id=$1",
    ["00000000-0000-0000-0000-000000000101"],
  );
  let unexpectedInsertAttempt = false;
  const existingResult = await ensureResidentInviteProfile(
    profileAdminClient(profileDb),
    {
      id:"00000000-0000-0000-0000-000000000101",
      fullName:"Alice B Resident",
      email:"alice-b@example.test",
    },
    () => { unexpectedInsertAttempt = true; },
  );
  assert.deepEqual(existingResult, {
    profileId:"00000000-0000-0000-0000-000000000101",
    created:false,
  });
  assert.equal(unexpectedInsertAttempt,false);
  const preserved = await profileDb.query(
    "SELECT full_name,email,role,active FROM profiles WHERE id=$1",
    ["00000000-0000-0000-0000-000000000101"],
  );
  assert.deepEqual(preserved.rows[0], {
    full_name:"Alice Resident",
    email:"alice@example.test",
    role:"resident",
    active:false,
  });
  await profileDb.query(
    "INSERT INTO workspace_members(workspace_id,user_id,role,legacy_id) VALUES ($1,$2,'resident',72001)",
    ["00000000-0000-0000-0000-000000000002","00000000-0000-0000-0000-000000000101"],
  );
  console.log("PASS runtime: resident workspace-B membership can be linked while the workspace-A global profile remains unchanged and inactive.");

  let newInsertAttempted = false;
  const newId = "00000000-0000-0000-0000-000000000202";
  const newResult = await ensureResidentInviteProfile(
    profileAdminClient(profileDb),
    { id:newId, fullName:"New Resident", email:"new-resident@example.test" },
    () => { newInsertAttempted = true; },
  );
  assert.deepEqual(newResult,{profileId:newId,created:true});
  assert.equal(newInsertAttempted,true);
  const newProfile = await profileDb.query(
    "SELECT full_name,email,role,active FROM profiles WHERE id=$1",
    [newId],
  );
  assert.deepEqual(newProfile.rows[0],{
    full_name:"New Resident",
    email:"new-resident@example.test",
    role:"resident",
    active:true,
  });
  console.log("PASS runtime: a new Auth identity receives its initial resident profile.");

  const racedId = "00000000-0000-0000-0000-000000000303";
  let raceInsertAttempted = false;
  const raceResult = await ensureResidentInviteProfile(
    profileAdminClient(profileDb,{
      beforeInsert: async (payload,db) => {
        await db.query(
          "INSERT INTO profiles(id,full_name,email,role,active) VALUES ($1,$2,$3,'resident',false)",
          [payload.id,"Concurrent profile","concurrent@example.test"],
        );
      },
    }),
    { id:racedId, fullName:"Invitation payload", email:"invite@example.test" },
    () => { raceInsertAttempted = true; },
  );
  assert.deepEqual(raceResult,{profileId:racedId,created:false,raceRecovered:true});
  assert.equal(raceInsertAttempted,true);
  const racedProfile = await profileDb.query(
    "SELECT full_name,email,active FROM profiles WHERE id=$1",
    [racedId],
  );
  assert.deepEqual(racedProfile.rows[0],{
    full_name:"Concurrent profile",
    email:"concurrent@example.test",
    active:false,
  });
  console.log("PASS runtime: concurrent profile creation is recovered by re-reading the primary key without overwriting the winning profile.");

  const uncertainId = "00000000-0000-0000-0000-000000000404";
  let uncertainInsertAttempted = false;
  await assert.rejects(
    ensureResidentInviteProfile(
      profileAdminClient(profileDb,{dropInsertRepresentation:true}),
      { id:uncertainId, fullName:"Uncertain Resident", email:"uncertain@example.test" },
      () => { uncertainInsertAttempted = true; },
    ),
    /non confermato/,
  );
  assert.equal(uncertainInsertAttempted,true);
  const uncertainRow = await profileDb.query(
    "SELECT id FROM profiles WHERE id=$1",
    [uncertainId],
  );
  assert.equal(uncertainRow.rows.length,1);
  console.log("PASS runtime: a committed insert with a missing returned representation is reported as unconfirmed, not falsely retried.");
} finally {
  await profileDb.close();
}

console.log("Resident invitation shared-global-profile isolation regression: PASS.");

console.log("PASS resident invite source wiring: link, profile and portal write outcomes are tracked and partial failures are returned for reconciliation.");
