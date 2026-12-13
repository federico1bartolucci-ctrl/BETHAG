import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const source = await readFile("src/main.tsx", "utf8");
const start = source.indexOf("const approvePortalRegistration = async (requestId: string, memberId: string) =>");
const end = source.indexOf("/* =======================================================", start);
assert.ok(start >= 0 && end > start, "approval handler exists");
const handler = source.slice(start, end);
assert.match(handler, /if \(!profile\.workspaceId\)\s*\{[\s\S]*?return;\s*\}/,
  "approval requires an active workspace");
assert.match(handler, /\.select\("id, condominiums!inner\(workspace_id,legacy_id\)"\)/,
  "member lookup joins the parent condominium");
assert.match(handler, /\.eq\("condominiums\.workspace_id", profile\.workspaceId\)/,
  "member lookup is restricted to the active workspace through its condominium");
assert.match(handler, /\.eq\("condominiums\.legacy_id", member\.condominiumId\)/,
  "member lookup is restricted to the selected condominium");
assert.match(handler, /\.eq\("legacy_id", localMemberId\)/,
  "member lookup retains the legacy member ID");
assert.doesNotMatch(handler, /\.eq\("workspace_id", profile\.workspaceId\)/,
  "condominium_members has no workspace_id column; scope through condominiums");
console.log("Portal approval workspace/condominium scope regression checks passed.");
