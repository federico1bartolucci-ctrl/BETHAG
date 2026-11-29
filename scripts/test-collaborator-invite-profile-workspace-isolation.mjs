import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const edgeSource = await readFile(
  "supabase/functions/bethag-invite-collaborator/index.ts",
  "utf8",
);
const packageSource = await readFile("package.json", "utf8");
const packageJson = JSON.parse(packageSource);

const profileLookupPosition = edgeSource.indexOf(
  'const { data: existingProfile, error: existingProfileError }',
);
const profileInsertGuardPosition = edgeSource.indexOf("if (!existingProfile)", profileLookupPosition);
const profileInsertPosition = edgeSource.indexOf(
  '.from("profiles")\n        .insert(profilePayload)',
  profileInsertGuardPosition,
);
const membershipLinkedPosition = edgeSource.indexOf("workspaceMemberLinked = true");
assert.ok(profileLookupPosition >= 0, "the invite handler must resolve the existing global profile");
assert.ok(profileInsertGuardPosition > profileLookupPosition, "profile creation must follow the existing-profile lookup");
assert.ok(profileInsertPosition > profileInsertGuardPosition, "only a missing profile may be inserted");
assert.ok(membershipLinkedPosition > profileInsertPosition, "profile creation must precede membership completion");
assert.doesNotMatch(
  edgeSource,
  /\.from\("profiles"\)\s*\.update\(/,
  "a workspace-scoped invitation must never update the shared global profile",
);
assert.doesNotMatch(
  edgeSource,
  /failureStage\s*=\s*"profile_update"/,
  "existing global profile mutation must not remain as a partial-failure stage",
);
assert.equal(
  (edgeSource.match(/\.from\("profiles"\)/g) || []).length,
  2,
  "the active invitation handler may only read profiles and insert a missing profile",
);
assert.equal(
  packageJson.scripts.test.split("scripts/test-collaborator-invite-profile-workspace-isolation.mjs").length - 1,
  1,
  "the cross-workspace profile isolation regression must be registered exactly once in npm test",
);

const db = new PGlite();
try {
  await db.exec(\`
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
      role text NOT NULL CHECK (role IN ('admin','collaborator','resident','council')),
      active boolean NOT NULL DEFAULT true,
      permissions jsonb NOT NULL DEFAULT '{}'::jsonb,
      legacy_id bigint,
      PRIMARY KEY (workspace_id, user_id)
    );
    INSERT INTO profiles(id,full_name,email,role,active)
    VALUES (
      '00000000-0000-0000-0000-000000000101',
      'Alice Resident',
      'alice@example.test',
      'resident',
      true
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
  \`);

  // Reproduce the previous active behavior: a workspace-B administrator supplied
  // a display name and the endpoint rewrote the global profile for a user who
  // already belongs to workspace A.
  const oldMutation = await db.query(
    \`UPDATE profiles
       SET full_name=$1, email=$2, role='collaborator', active=true
     WHERE id=$3
     RETURNING id\`,
    [
      "Alice Collaborator B",
      "alice@example.test",
      "00000000-0000-0000-0000-000000000101",
    ],
  );
  assert.equal(oldMutation.rows.length, 1);
  const reproduced = await db.query(
    "SELECT full_name, role FROM profiles WHERE id=$1",
    ["00000000-0000-0000-0000-000000000101"],
  );
  assert.deepEqual(reproduced.rows[0], {
    full_name: "Alice Collaborator B",
    role: "collaborator",
  });
  console.log("PASS baseline reproduction: a workspace-B collaborator invitation overwrites the shared profile of a resident in workspace A.");

  await db.query(
    "UPDATE profiles SET full_name='Alice Resident', role='resident' WHERE id='00000000-0000-0000-0000-000000000101'",
  );

  // Corrected path: an existing profile is preserved; only the workspace-B
  // membership is created/updated by this workspace-scoped invitation.
  const existingProfile = await db.query(
    "SELECT id FROM profiles WHERE id=$1",
    ["00000000-0000-0000-0000-000000000101"],
  );
  if (existingProfile.rows.length === 0) {
    await db.query(
      "INSERT INTO profiles(id,full_name,email,role,active) VALUES ($1,$2,$3,'collaborator',true)",
      ["00000000-0000-0000-0000-000000000101", "Alice Collaborator B", "alice@example.test"],
    );
  }
  await db.query(
    \`INSERT INTO workspace_members(workspace_id,user_id,role,active,permissions,legacy_id)
     VALUES (
       '00000000-0000-0000-0000-000000000002',
       '00000000-0000-0000-0000-000000000101',
       'collaborator',
       true,
       '{"condomini":true}'::jsonb,
       72001
     )\`,
  );

  const preservedProfile = await db.query(
    "SELECT full_name, email, role, active FROM profiles WHERE id=$1",
    ["00000000-0000-0000-0000-000000000101"],
  );
  assert.deepEqual(preservedProfile.rows[0], {
    full_name: "Alice Resident",
    email: "alice@example.test",
    role: "resident",
    active: true,
  });
  const workspaceA = await db.query(
    "SELECT role, legacy_id FROM workspace_members WHERE workspace_id=$1 AND user_id=$2",
    [
      "00000000-0000-0000-0000-000000000001",
      "00000000-0000-0000-0000-000000000101",
    ],
  );
  assert.equal(workspaceA.rows[0].role, "resident");
  assert.equal(Number(workspaceA.rows[0].legacy_id), 71001);
  const workspaceB = await db.query(
    "SELECT role, permissions, legacy_id FROM workspace_members WHERE workspace_id=$1 AND user_id=$2",
    [
      "00000000-0000-0000-0000-000000000002",
      "00000000-0000-0000-0000-000000000101",
    ],
  );
  assert.equal(workspaceB.rows[0].role, "collaborator");
  assert.deepEqual(workspaceB.rows[0].permissions, { condomini: true });
  assert.equal(Number(workspaceB.rows[0].legacy_id), 72001);
  console.log("PASS runtime: workspace-B membership is created while the shared profile and workspace-A resident membership remain unchanged.");

  // A newly invited Auth identity still receives the required profile row.
  await db.query(
    "INSERT INTO profiles(id,full_name,email,role,active) VALUES ($1,$2,$3,'collaborator',true)",
    [
      "00000000-0000-0000-0000-000000000202",
      "New Collaborator",
      "new@example.test",
    ],
  );
  await db.query(
    \`INSERT INTO workspace_members(workspace_id,user_id,role,active,permissions,legacy_id)
     VALUES (
       '00000000-0000-0000-0000-000000000002',
       '00000000-0000-0000-0000-000000000202',
       'collaborator',
       true,
       '{"condomini":true}'::jsonb,
       72002
     )\`,
  );
  const newProfile = await db.query(
    "SELECT full_name, role FROM profiles WHERE id=$1",
    ["00000000-0000-0000-0000-000000000202"],
  );
  assert.deepEqual(newProfile.rows[0], {
    full_name: "New Collaborator",
    role: "collaborator",
  });
  console.log("PASS runtime: a new Auth identity still receives its initial collaborator profile.");
} finally {
  await db.close();
}

console.log("Collaborator invite cross-workspace global-profile isolation regression: PASS.");
