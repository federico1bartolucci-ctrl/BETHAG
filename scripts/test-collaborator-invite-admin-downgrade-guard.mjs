import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { getCollaboratorInviteRoleConflict } from "../supabase/functions/_shared/collaborator-invite-role-guard.mjs";

const schemaSource = await readFile(
  "supabase/migrations/20261017000001_bethag_baseline_schema.sql",
  "utf8",
);
assert.match(
  schemaSource,
  /ADD CONSTRAINT "workspace_members_role_check" CHECK \(role = ANY \(ARRAY\['admin'::text, 'collaborator'::text, 'resident'::text, 'council'::text\]\)\)/,
  "the canonical workspace_members schema permits resident and council roles",
);

const db = new PGlite();
try {
  await db.exec(`
    CREATE TABLE workspace_members (
      workspace_id uuid NOT NULL,
      user_id uuid NOT NULL,
      role text NOT NULL CHECK (role IN ('admin','collaborator','resident','council')),
      active boolean NOT NULL DEFAULT true,
      permissions jsonb NOT NULL DEFAULT '{}'::jsonb,
      legacy_id bigint,
      PRIMARY KEY (workspace_id,user_id),
      UNIQUE (workspace_id,legacy_id)
    );
    INSERT INTO workspace_members(workspace_id,user_id,role,active,permissions,legacy_id)
    VALUES (
      '00000000-0000-0000-0000-000000000001',
      '00000000-0000-0000-0000-000000000101',
      'resident',
      true,
      '{}'::jsonb,
      71001
    );
  `);

  // Reproduce the old active upsert: an existing resident row sharing the legacy ID
  // was resolved to its Auth user and overwritten as a collaborator.
  await db.query(
    `INSERT INTO workspace_members(workspace_id,user_id,role,active,permissions,legacy_id)
     VALUES ($1,$2,'collaborator',true,'{"condomini":true}'::jsonb,71001)
     ON CONFLICT (workspace_id,user_id) DO UPDATE
       SET role=excluded.role, active=excluded.active,
           permissions=excluded.permissions, legacy_id=excluded.legacy_id`,
    [
      "00000000-0000-0000-0000-000000000001",
      "00000000-0000-0000-0000-000000000101",
    ],
  );
  const reproduced = await db.query(
    "SELECT role, permissions FROM workspace_members WHERE workspace_id=$1 AND user_id=$2",
    [
      "00000000-0000-0000-0000-000000000001",
      "00000000-0000-0000-0000-000000000101",
    ],
  );
  assert.equal(reproduced.rows[0].role, "collaborator");
  assert.deepEqual(reproduced.rows[0].permissions, { condomini: true });
  console.log("PASS baseline reproduction: collaborator invite upsert silently promotes an existing resident membership and assigns collaborator permissions.");
} finally {
  await db.close();
}

// A different legacy ID does not make an existing resident membership disappear:
// the unique upsert key is (workspace_id, user_id), not (workspace_id, legacy_id).
const sameUserDb = new PGlite();
try {
  await sameUserDb.exec(`
    CREATE TABLE workspace_members (
      workspace_id uuid NOT NULL,
      user_id uuid NOT NULL,
      role text NOT NULL CHECK (role IN ('admin','collaborator','resident','council')),
      active boolean NOT NULL DEFAULT true,
      permissions jsonb NOT NULL DEFAULT '{}'::jsonb,
      legacy_id bigint,
      PRIMARY KEY (workspace_id,user_id),
      UNIQUE (workspace_id,legacy_id)
    );
    INSERT INTO workspace_members(workspace_id,user_id,role,active,permissions,legacy_id)
    VALUES (
      '00000000-0000-0000-0000-000000000001',
      '00000000-0000-0000-0000-000000000101',
      'resident',
      true,
      '{}'::jsonb,
      71001
    );
  `);

  const requestedLegacyLookup = await sameUserDb.query(
    "SELECT user_id, role FROM workspace_members WHERE workspace_id=$1 AND legacy_id=$2",
    ["00000000-0000-0000-0000-000000000001", 71002],
  );
  assert.equal(requestedLegacyLookup.rows.length, 0, "a new legacy ID does not find the resident row");

  const userIdentityLookup = await sameUserDb.query(
    "SELECT role, legacy_id FROM workspace_members WHERE workspace_id=$1 AND user_id=$2",
    [
      "00000000-0000-0000-0000-000000000001",
      "00000000-0000-0000-0000-000000000101",
    ],
  );
  assert.equal(userIdentityLookup.rows[0].role, "resident");
  assert.equal(
    getCollaboratorInviteRoleConflict(userIdentityLookup.rows[0].role).code,
    "COLLABORATOR_INVITE_ROLE_CONFLICT",
    "the user-identity lookup must reject a resident even when the requested legacy ID differs",
  );

  // Reproduce the old ON CONFLICT(workspace_id,user_id) behavior after the
  // legacy-ID lookup returned no row: it silently overwrote the resident role.
  await sameUserDb.query(
    `INSERT INTO workspace_members(workspace_id,user_id,role,active,permissions,legacy_id)
     VALUES ($1,$2,'collaborator',true,'{"condomini":true}'::jsonb,71002)
     ON CONFLICT (workspace_id,user_id) DO UPDATE
       SET role=excluded.role, active=excluded.active,
           permissions=excluded.permissions, legacy_id=excluded.legacy_id`,
    [
      "00000000-0000-0000-0000-000000000001",
      "00000000-0000-0000-0000-000000000101",
    ],
  );
  const oldUpsertResult = await sameUserDb.query(
    "SELECT role, legacy_id FROM workspace_members WHERE workspace_id=$1 AND user_id=$2",
    [
      "00000000-0000-0000-0000-000000000001",
      "00000000-0000-0000-0000-000000000101",
    ],
  );
  assert.equal(oldUpsertResult.rows[0].role, "collaborator");
  assert.equal(Number(oldUpsertResult.rows[0].legacy_id), 71002);
  console.log("PASS baseline reproduction: a new legacy ID misses the existing resident row, then the old user-key upsert silently promotes it.");

  // A conditional update cannot overwrite a role changed concurrently after
  // the read: the role predicate returns zero rows and leaves resident intact.
  await sameUserDb.query(
    "UPDATE workspace_members SET role='resident', legacy_id=71001 WHERE workspace_id=$1 AND user_id=$2",
    [
      "00000000-0000-0000-0000-000000000001",
      "00000000-0000-0000-0000-000000000101",
    ],
  );
  const guardedRace = await sameUserDb.query(
    `UPDATE workspace_members
       SET role='collaborator', legacy_id=71002, permissions='{"condomini":true}'::jsonb
     WHERE workspace_id=$1 AND user_id=$2 AND role='collaborator'
     RETURNING user_id`,
    [
      "00000000-0000-0000-0000-000000000001",
      "00000000-0000-0000-0000-000000000101",
    ],
  );
  assert.equal(guardedRace.rows.length, 0, "a role changed to resident must not be overwritten by a stale collaborator update");
  const raceResult = await sameUserDb.query(
    "SELECT role, legacy_id FROM workspace_members WHERE workspace_id=$1 AND user_id=$2",
    [
      "00000000-0000-0000-0000-000000000001",
      "00000000-0000-0000-0000-000000000101",
    ],
  );
  assert.equal(raceResult.rows[0].role, "resident");
  assert.equal(Number(raceResult.rows[0].legacy_id), 71001);
} finally {
  await sameUserDb.close();
}

const adminConflict = getCollaboratorInviteRoleConflict("admin");
assert.equal(adminConflict.code, "COLLABORATOR_INVITE_ADMIN_DOWNGRADE_BLOCKED");
assert.equal(adminConflict.status, undefined);
assert.match(adminConflict.error, /amministratore/i);

for (const role of ["resident", "council"]) {
  const conflict = getCollaboratorInviteRoleConflict(role);
  assert.equal(conflict.code, "COLLABORATOR_INVITE_ROLE_CONFLICT");
  assert.match(conflict.error, /ruolo non collaboratore/i);
}
assert.equal(getCollaboratorInviteRoleConflict("collaborator"), null);
assert.equal(getCollaboratorInviteRoleConflict(null), null);
assert.equal(getCollaboratorInviteRoleConflict(undefined), null);
assert.equal(getCollaboratorInviteRoleConflict("unexpected-role").code, "COLLABORATOR_INVITE_ROLE_CONFLICT");

const edgeSource = await readFile(
  "supabase/functions/bethag-invite-collaborator/index.ts",
  "utf8",
);
const packageSource = await readFile("package.json", "utf8");
assert.match(
  edgeSource,
  /getCollaboratorInviteRoleConflict\(existing\?\.role\)/,
  "active Edge Function must use the shared role guard",
);
assert.doesNotMatch(
  edgeSource,
  /if \(existing\?\.role === "admin"\)/,
  "the old admin-only guard must not remain",
);

const lookupStart = edgeSource.indexOf('const { data: existing, error: existingError }');
const legacyRoleGuardPosition = edgeSource.indexOf("getCollaboratorInviteRoleConflict(existing?.role)", lookupStart);
const invitationPosition = edgeSource.indexOf("inviteUserByEmail", lookupStart);
const targetUserLookupStart = edgeSource.indexOf('const { data: targetMembership, error: targetMembershipError }');
const targetUserRoleGuardPosition = edgeSource.indexOf("getCollaboratorInviteRoleConflict(targetMembership?.role)", targetUserLookupStart);
const profileLookupPosition = edgeSource.indexOf('const { data: existingProfile, error: existingProfileError }', targetUserLookupStart);
const memberPayloadPosition = edgeSource.indexOf("const workspaceMemberPayload = {", profileLookupPosition);
const memberUpdatePosition = edgeSource.indexOf(".update(workspaceMemberPayload)", memberPayloadPosition);
const memberInsertPosition = edgeSource.indexOf(".insert(workspaceMemberPayload)", memberPayloadPosition);
const membershipLinkedPosition = edgeSource.indexOf("workspaceMemberLinked = true", memberPayloadPosition);
assert.ok(lookupStart >= 0 && legacyRoleGuardPosition > lookupStart, "legacy-ID role guard must follow the legacy-ID lookup");
assert.ok(invitationPosition > legacyRoleGuardPosition, "legacy-ID role guard must precede Auth invitation");
assert.ok(targetUserLookupStart > invitationPosition, "user-identity lookup must run after target Auth user resolution");
assert.match(
  edgeSource.slice(targetUserLookupStart, targetUserRoleGuardPosition),
  /\.eq\("workspace_id", workspaceId\)[\s\S]*\.eq\("user_id", targetUserId\)/,
  "the second role lookup must use the unique workspace/user identity",
);
assert.ok(targetUserRoleGuardPosition > targetUserLookupStart, "user-identity role guard must follow its lookup");
assert.ok(profileLookupPosition > targetUserRoleGuardPosition, "user-identity role guard must precede profile reads and writes");
assert.ok(memberPayloadPosition > profileLookupPosition, "membership persistence must follow profile preparation");
assert.ok(memberUpdatePosition > memberPayloadPosition, "existing collaborator memberships must use a conditional update");
assert.ok(memberInsertPosition > memberPayloadPosition, "new collaborator memberships must use insert, not upsert");
assert.ok(membershipLinkedPosition > Math.max(memberUpdatePosition, memberInsertPosition), "membership is marked linked only after a confirmed write");
assert.match(
  edgeSource.slice(memberUpdatePosition, memberUpdatePosition + 500),
  /\.eq\("role", "collaborator"\)/,
  "existing membership update must fail closed if its role changed concurrently",
);
assert.doesNotMatch(
  edgeSource,
  /\.from\("workspace_members"\)\s*\.upsert\(/,
  "the active invitation path must not overwrite an existing workspace/user role with upsert",
);

const testCommand = packageSource.match(/"test":\s*"([^"]+)"/)?.[1] || "";
assert.equal(
  testCommand.split("scripts/test-collaborator-invite-admin-downgrade-guard.mjs").length - 1,
  1,
  "the role-conflict runtime regression must remain registered exactly once in npm test",
);
console.log("PASS collaborator invite role guard runtime: same-legacy-ID and same-user/different-legacy-ID resident conflicts fail closed; conditional updates cannot overwrite concurrent role changes; new memberships use insert.");
