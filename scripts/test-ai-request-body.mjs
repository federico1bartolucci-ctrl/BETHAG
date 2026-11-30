import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { AI_REQUEST_BODY_MAX_BYTES, parseAiRequestBody, readAiRequestBodyWithDeadline } from "../supabase/functions/_shared/ai-request-body.mjs";
import { createAiProcessingDeadline } from "../supabase/functions/_shared/ai-processing-deadline.js";


assert.equal(AI_REQUEST_BODY_MAX_BYTES, 256 * 1024);

const successfulRequest = new Request("https://bethag.invalid/ai", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    workspaceId: "workspace-a",
    files: [{ filename: "invoice.pdf", storagePath: "workspace-a/invoice.pdf" }],
  }),
});
const successfulDeadline = createAiProcessingDeadline(fetch, 1000);
successfulDeadline.start();
const successfulRead = await readAiRequestBodyWithDeadline(successfulRequest, successfulDeadline);
assert.equal(successfulRead.ok, true);
assert.equal(parseAiRequestBody(successfulRead.text).ok, true);

let timedOutBodyCancelled = false;
const stalledBody = new ReadableStream({
  start(controller) {
    controller.enqueue(new TextEncoder().encode('{"workspaceId":"workspace-a",'));
  },
  cancel() {
    timedOutBodyCancelled = true;
  },
});
const stalledRequest = new Request("https://bethag.invalid/ai", {
  method: "POST",
  body: stalledBody,
  duplex: "half",
});
const stalledDeadline = createAiProcessingDeadline(fetch, 35);
stalledDeadline.start();
const stalledRead = await readAiRequestBodyWithDeadline(stalledRequest, stalledDeadline);
assert.deepEqual(stalledRead, {
  ok: false,
  code: "AI_PROCESSING_DEADLINE_EXCEEDED",
});
assert.equal(timedOutBodyCancelled, true, "deadline expiry must cancel a stalled incoming request body");

let declaredOversizeCancelled = false;
const declaredOversizeBody = new ReadableStream({
  start(controller) {
    controller.enqueue(new Uint8Array([1]));
  },
  cancel() {
    declaredOversizeCancelled = true;
  },
});
const declaredOversizeRequest = {
  headers: new Headers({ "Content-Length": String(AI_REQUEST_BODY_MAX_BYTES + 1) }),
  body: declaredOversizeBody,
  signal: new AbortController().signal,
};
const declaredOversizeDeadline = createAiProcessingDeadline(fetch, 1000);
declaredOversizeDeadline.start();
const declaredOversizeRead = await readAiRequestBodyWithDeadline(declaredOversizeRequest, declaredOversizeDeadline);
assert.deepEqual(declaredOversizeRead, {
  ok: false,
  code: "AI_REQUEST_BODY_TOO_LARGE",
});
assert.equal(declaredOversizeCancelled, true, "oversized Content-Length must be rejected before body consumption");

let streamedOversizeCancelled = false;
const streamedOversizeBody = new ReadableStream({
  start(controller) {
    controller.enqueue(new Uint8Array(33));
  },
  cancel() {
    streamedOversizeCancelled = true;
  },
});
const streamedOversizeRequest = {
  headers: new Headers(),
  body: streamedOversizeBody,
  signal: new AbortController().signal,
};
const streamedOversizeDeadline = createAiProcessingDeadline(fetch, 1000);
streamedOversizeDeadline.start();
const streamedOversizeRead = await readAiRequestBodyWithDeadline(streamedOversizeRequest, streamedOversizeDeadline, 32);
assert.deepEqual(streamedOversizeRead, {
  ok: false,
  code: "AI_REQUEST_BODY_TOO_LARGE",
});

assert.equal(streamedOversizeCancelled, true, "streamed bytes must be counted even when Content-Length is absent");

let clientAbortedBodyCancelled = false;
const clientAbortedBody = new ReadableStream({
  start(controller) {
    controller.enqueue(new TextEncoder().encode('{"workspaceId":"workspace-a",'));
  },
  cancel() {
    clientAbortedBodyCancelled = true;
  },
});
const clientAbortController = new AbortController();
const clientAbortedRequest = new Request("https://bethag.invalid/ai", {
  method: "POST",
  body: clientAbortedBody,
  duplex: "half",
  signal: clientAbortController.signal,
});
const clientAbortDeadline = createAiProcessingDeadline(fetch, 1000);
clientAbortDeadline.start();
const clientAbortRead = readAiRequestBodyWithDeadline(clientAbortedRequest, clientAbortDeadline);
clientAbortController.abort(new DOMException("client disconnected", "AbortError"));
await assert.rejects(clientAbortRead);
assert.equal(clientAbortedBodyCancelled, true, "client disconnect must cancel the incoming request body");

console.log("PASS runtime: stalled incoming AI request bodies are cancelled by the shared deadline.");
console.log("PASS runtime: AI request bodies are capped at 256 KiB using Content-Length and actual streamed bytes.");
console.log("PASS runtime: client abort cancels incoming AI request-body consumption.");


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
  assert.ok(source.includes('readAiRequestBodyWithDeadline } from "../_shared/ai-request-body.mjs"'));
  const bodyRead = source.search(/readAiRequestBodyWithDeadline\(req,\s*aiProcessingDeadline\)/);
  const bodyParse = source.indexOf("parseAiRequestBody(requestBody.text)", bodyRead);
  const bodyGuard = source.indexOf("AI_REQUEST_BODY_INVALID", bodyParse);
  assert.ok(bodyRead >= 0, path + " must stream the request body through the shared deadline");
  assert.ok(bodyParse > bodyRead, path + " must parse only after bounded body consumption");
  assert.doesNotMatch(source, /req\.text\(\)|req\.json\(\)/, path + " must not use unbounded body convenience readers");
  assert.ok(source.includes("AI_REQUEST_BODY_TOO_LARGE"), path + " must reject oversized request bodies");
  assert.match(source, /Corpo della richiesta troppo grande/);
  assert.match(source, /,\s*413\)/);
  const membershipLookup = source.indexOf('.from("workspace_members")');
  const entitlementCheck = source.indexOf("checkWorkspacePlanEntitlement(");
  const fileValidation = source.indexOf("validateAiDocumentRequestFiles(files, workspaceId)");
  const storageDownload = source.indexOf("downloadAiDocumentWithByteLimit(");
  const openAiUpload = source.search(/requestAiProviderJson\(\s*(?:fetch|aiProcessingDeadline\.fetch)\s*,\s*"https:\/\/api\.openai\.com\/v1\/files"/);

  assert.ok(bodyParse >= 0, path + " must use the tested JSON request parser");
  assert.ok(bodyGuard > bodyParse, path + " must reject malformed JSON with HTTP 400");
  assert.ok(membershipLookup > bodyParse, path + " must validate the request before workspace database lookup");
  assert.ok(entitlementCheck > bodyParse, path + " must validate the request before plan lookup");
  assert.ok(fileValidation > bodyParse, path + " must validate the request before file checks");
  assert.ok(storageDownload > bodyParse, path + " must validate the request before bounded Storage downloads");
  assert.doesNotMatch(source, /\.storage\.from\(["']bethag-documents["']\)\.download\(/,
    path + " must not materialize unbounded Storage downloads");
  assert.ok(openAiUpload > bodyParse, path + " must validate the request before OpenAI uploads");
  assert.doesNotMatch(source, /await req\.json\(\)/, path + " must not bypass the tested parser");
  assert.doesNotMatch(source, /String\(\s*(?:payload|p)\.workspaceId/, path + " must not coerce non-string workspace IDs");
}

console.log("AI request-body runtime regression: malformed JSON, non-object roots and coercive workspace/files values rejected before database, Storage or OpenAI operations: PASS");
