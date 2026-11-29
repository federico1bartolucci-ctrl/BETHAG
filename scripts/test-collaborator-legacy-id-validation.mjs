import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseCollaboratorLegacyId } from "../supabase/functions/_shared/collaborator-legacy-id.mjs";

const valid = [
  [1, 1],
  [42, 42],
  ["42", 42],
  [" 42 ", 42],
  ["00042", 42],
  [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  [String(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER],
];
for (const [input, expected] of valid) {
  assert.equal(parseCollaboratorLegacyId(input), expected, "valid positive safe legacy ID must be preserved");
}

const invalid = [
  undefined,
  null,
  "",
  "   ",
  0,
  "0",
  -1,
  "-1",
  1.5,
  "1.5",
  "1e3",
  "9007199254740992",
  "9007199254740993",
  Number.MAX_SAFE_INTEGER + 1,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  true,
  false,
  [],
  {},
];
for (const input of invalid) {
  assert.equal(parseCollaboratorLegacyId(input), null, "invalid legacy ID must fail closed");
}

assert.equal(Number("9007199254740993"), 9007199254740992, "fixture must reproduce JavaScript precision loss");

const edgeSource = await readFile(
  new URL("../supabase/functions/bethag-invite-collaborator/index.ts", import.meta.url),
  "utf8",
);
assert.match(edgeSource, /parseCollaboratorLegacyId\(body\.legacyId\)/, "active Edge Function must use strict parser");
assert.doesNotMatch(edgeSource, /Number\(body\.legacyId\s*\|\|\s*0\)/, "active Edge Function must not coerce before validation");

const validationPosition = edgeSource.indexOf("legacyId === null");
const membershipLookupPosition = edgeSource.indexOf('.from("workspace_members")');
const invitationPosition = edgeSource.indexOf("inviteUserByEmail");
const profileInsertPosition = edgeSource.indexOf('.from("profiles")');
const membershipUpdatePosition = edgeSource.indexOf(".update(workspaceMemberPayload)");
const membershipInsertPosition = edgeSource.indexOf(".insert(workspaceMemberPayload)");
assert.ok(validationPosition >= 0, "invalid legacy IDs must be rejected explicitly");
assert.ok(membershipLookupPosition > validationPosition, "validation must precede membership lookup");
assert.ok(invitationPosition > validationPosition, "validation must precede Auth invitation");
assert.ok(profileInsertPosition > validationPosition, "validation must precede profile writes");
assert.ok(membershipUpdatePosition > validationPosition, "validation must precede conditional membership updates");
assert.ok(membershipInsertPosition > validationPosition, "validation must precede membership inserts");
assert.doesNotMatch(
  edgeSource,
  /\.from\("workspace_members"\)\s*\.upsert\(/,
  "legacy ID validation must not lead into a role-overwriting workspace membership upsert",
);

console.log("Collaborator invite positive safe-integer legacy ID runtime regression: PASS; validation precedes conditional update and insert, with no role-overwriting upsert.");
