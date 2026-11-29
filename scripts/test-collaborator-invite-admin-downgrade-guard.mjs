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
const guardPosition = edgeSource.indexOf("getCollaboratorInviteRoleConflict(existing?.role)", lookupStart);
const invitationPosition = edgeSource.indexOf("inviteUserByEmail", lookupStart);
const upsertPosition = edgeSource.indexOf(
  '.upsert({',
  edgeSource.indexOf('.from("workspace_members")', lookupStart),
);
assert.ok(lookupStart >= 0 && guardPosition > lookupStart, "role guard must follow existing membership lookup");
assert.ok(invitationPosition > guardPosition, "role guard must precede Auth invitation");
assert.ok(upsertPosition > guardPosition, "role guard must precede membership upsert");

const testCommand = packageSource.match(/"test":\s*"([^"]+)"/)?.[1] || "";
assert.equal(
  testCommand.split("scripts/test-collaborator-invite-admin-downgrade-guard.mjs").length - 1,
  1,
  "the role-conflict runtime regression must remain registered exactly once in npm test",
);
console.log("PASS collaborator invite role guard runtime: admin, resident, council and unknown roles fail closed; existing collaborator and new membership remain allowed; guard runs before Auth and membership writes.");
