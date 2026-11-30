import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { aiProviderFailure } from "../supabase/functions/_shared/ai-provider-failure.js";

const expected = {
  upload: {
    status: 502,
    code: "AI_PROVIDER_UPLOAD_FAILED",
    error: "Il servizio AI non è riuscito a ricevere i documenti. Riprova più tardi.",
  },
  analysis: {
    status: 502,
    code: "AI_PROVIDER_ANALYSIS_FAILED",
    error: "Il servizio AI non è riuscito a completare l'analisi. Riprova più tardi.",
  },
  processing: {
    status: 500,
    code: "AI_PROCESSING_FAILED",
    error: "Errore interno durante l'elaborazione AI. Riprova più tardi.",
  },
  unavailable: {
    status: 503,
    code: "AI_SERVICE_UNAVAILABLE",
    error: "Il servizio AI è temporaneamente non disponibile.",
  },
  deadline: {
    status: 504,
    code: "AI_PROCESSING_DEADLINE_EXCEEDED",
    error: "Tempo massimo di elaborazione AI superato. Riduci il numero o la dimensione dei documenti e riprova.",
  },
};

for (const [phase, result] of Object.entries(expected)) {
  assert.deepEqual(aiProviderFailure(phase), result);
  assert.notEqual(aiProviderFailure(phase), result, "callers receive a fresh payload object");
}
assert.deepEqual(aiProviderFailure("unexpected-provider-phase"), expected.processing);

const privateDiagnostics = [
  "Authorization: Bearer sk-provider-secret",
  "internal database table workspace_members",
  "OpenAI request id req-internal-123",
  "https://internal-provider-host.invalid/trace",
];
for (const phase of Object.keys(expected)) {
  const publicPayload = JSON.stringify(aiProviderFailure(phase));
  for (const diagnostic of privateDiagnostics) {
    assert.equal(publicPayload.includes(diagnostic), false);
  }
}

for (const path of [
  "../supabase/functions/bethag-ai-document/index.ts",
  "../supabase/functions/bethag-ai-condominium/index.ts",
]) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  assert.ok(source.includes('import { aiProviderFailure } from "../_shared/ai-provider-failure.js"'),
    path + " must use the shared public error contract");
  assert.ok(source.includes('aiProviderFailure("upload")'),
    path + " must sanitize OpenAI file-upload failures");
  assert.ok(source.includes('aiProviderFailure("analysis")'),
    path + " must sanitize OpenAI analysis failures");
  assert.ok(source.includes('aiProviderFailure("processing")'),
    path + " must sanitize unhandled internal failures");
  assert.ok(source.includes('aiProviderFailure("unavailable")'),
    path + " must not expose missing provider configuration details");
  assert.doesNotMatch(source, /uploaded\?\.error\?\.message/,
    path + " must not return raw OpenAI upload error messages");
  assert.doesNotMatch(source, /(?:data|openaiData)\?\.error\?\.message/,
    path + " must not return raw OpenAI analysis error messages");
  assert.doesNotMatch(source, /error:\s*(?:e|error)\s+instanceof\s+Error\s*\?\s*(?:e|error)\.message/,
    path + " must not serialize caught internal exception messages");
  assert.match(source, /readAiRequestBodyWithDeadline\\(req,\\s*aiProcessingDeadline\\)/,
    path + " must read the request body under the shared processing deadline");
  assert.match(source, /parseAiRequestBody\\(requestBody\\.text\\)/,
    path + " must retain the strict request-body parser from the parent PR");
  assert.doesNotMatch(source, /req\\.text\\(\\)|req\\.json\\(\\)/,
    path + " must not bypass bounded request-body consumption");
  assert.ok(source.includes("validateAiDocumentRequestFiles(files, workspaceId)"),
    path + " must retain the server-side file/workspace validation");
}

const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.equal(
  packageJson.scripts.test.split("scripts/test-ai-provider-error-sanitization.mjs").length - 1,
  1,
  "AI provider error sanitization regression must be registered exactly once",
);

console.log("AI Edge Function provider/internal error sanitization regression: PASS");
console.log("Both AI handlers expose stable generic errors and retain strict request validation: PASS");
