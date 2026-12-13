import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseAiRequestBody } from "../supabase/functions/_shared/ai-request-body.mjs";

const validBody = JSON.stringify({
  workspaceId: "workspace-a",
  files: [{ filename: "invoice.pdf", storagePath: "workspace-a/invoice.pdf" }],
});
assert.deepEqual(parseAiRequestBody(validBody), {
  ok: true,
  value: {
    workspaceId: "workspace-a",
    files: [{ filename: "invoice.pdf", storagePath: "workspace-a/invoice.pdf" }],
  },
});

for (const body of [
  "",
  " ",
  "{",
  "{\"workspaceId\":",
  "not-json",
  "undefined",
  "null",
  "[]",
  "[{\"workspaceId\":\"workspace-a\",\"files\":[{}]}]",
  "\"workspace-a\"",
  "42",
  "true",
  "false",
]) {
  assert.deepEqual(parseAiRequestBody(body), {
    ok: false,
    code: "AI_REQUEST_BODY_INVALID",
  }, "Malformed or non-object JSON must fail closed: " + JSON.stringify(body));
}

for (const payload of [
  {},
  { workspaceId: "", files: [{}] },
  { workspaceId: "   ", files: [{}] },
  { workspaceId: " workspace-a", files: [{}] },
  { workspaceId: "workspace-a ", files: [{}] },
  { workspaceId: 42, files: [{}] },
  { workspaceId: true, files: [{}] },
  { workspaceId: ["workspace-a"], files: [{}] },
  { workspaceId: { value: "workspace-a" }, files: [{}] },
  { workspaceId: "workspace-a", files: [] },
  { workspaceId: "workspace-a", files: null },
  { workspaceId: "workspace-a", files: {} },
  { workspaceId: "workspace-a", files: "invoice.pdf" },
]) {
  assert.deepEqual(parseAiRequestBody(JSON.stringify(payload)), {
    ok: false,
    code: "AI_REQUEST_FIELDS_INVALID",
  }, "Invalid workspaceId/files fields must fail closed: " + JSON.stringify(payload));
}

for (const path of [
  "../supabase/functions/bethag-ai-document/index.ts",
  "../supabase/functions/bethag-ai-condominium/index.ts",
]) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  const bodyParse = source.indexOf("parseAiRequestBody(await req.text())");
  const bodyGuard = source.indexOf("AI_REQUEST_BODY_INVALID", bodyParse);
  const membershipLookup = source.indexOf('.from("workspace_members")');
  const entitlementCheck = source.indexOf("checkWorkspacePlanEntitlement(");
  const fileValidation = source.indexOf("validateAiDocumentRequestFiles(files, workspaceId)");
  const storageDownload = source.indexOf('.storage.from("bethag-documents").download(');
  const openAiUpload = source.search(/requestAiProviderJson\\(\\s*(?:fetch|aiProcessingDeadline\\.fetch)\\s*,\s*"https:\/\/api\.openai\.com\/v1\/files"/);

  assert.ok(bodyParse >= 0, path + " must use the tested JSON request parser");
  assert.ok(bodyGuard > bodyParse, path + " must reject malformed JSON with HTTP 400");
  assert.ok(membershipLookup > bodyParse, path + " must validate the request before workspace database lookup");
  assert.ok(entitlementCheck > bodyParse, path + " must validate the request before plan lookup");
  assert.ok(fileValidation > bodyParse, path + " must validate the request before file checks");
  assert.ok(storageDownload > bodyParse, path + " must validate the request before Storage downloads");
  assert.ok(openAiUpload > bodyParse, path + " must validate the request before OpenAI uploads");
  assert.doesNotMatch(source, /await req\.json\(\)/, path + " must not bypass the tested parser");
  assert.doesNotMatch(source, /String\(\s*(?:payload|p)\.workspaceId/, path + " must not coerce non-string workspace IDs");
}

console.log("AI request-body runtime regression: malformed JSON, non-object roots and coercive workspace/files values rejected before database, Storage or OpenAI operations: PASS");