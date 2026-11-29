import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { aiProviderFailure } from "../supabase/functions/_shared/ai-provider-failure.js";
import { requestAiProviderJson } from "../supabase/functions/_shared/ai-provider-json.js";

const secretTransportError = new TypeError("socket failed for https://internal-provider.invalid with Authorization: Bearer sk-secret");
const secretParseError = new SyntaxError("unexpected token near internal-provider-response-secret");

function response({ ok, status, payload, parseError = null }) {
  return {
    ok,
    status,
    async json() {
      if (parseError) throw parseError;
      return payload;
    },
  };
}

for (const phase of ["upload", "analysis"]) {
  const transport = await requestAiProviderJson(
    async () => { throw secretTransportError; },
    "https://api.openai.com/test",
    {},
    phase,
  );
  assert.equal(transport.ok, false);
  assert.equal(transport.kind, "transport");
  assert.equal(transport.response, null);
  assert.equal(transport.error, secretTransportError);
  assert.equal(transport.errorName, "TypeError");
  assert.deepEqual(transport.failure, aiProviderFailure(phase));
  assert.equal(JSON.stringify(transport.failure).includes("sk-secret"), false);

  const invalidJson = await requestAiProviderJson(
    async () => response({ ok: false, status: 502, payload: null, parseError: secretParseError }),
    "https://api.openai.com/test",
    {},
    phase,
  );
  assert.equal(invalidJson.ok, false);
  assert.equal(invalidJson.kind, "invalid-json");
  assert.equal(invalidJson.response.status, 502);
  assert.equal(invalidJson.error, secretParseError);
  assert.equal(invalidJson.errorName, "SyntaxError");
  assert.deepEqual(invalidJson.failure, aiProviderFailure(phase));
  assert.equal(JSON.stringify(invalidJson.failure).includes("internal-provider-response-secret"), false);

  const httpFailure = await requestAiProviderJson(
    async () => response({
      ok: false,
      status: 429,
      payload: { error: { code: "rate_limit", type: "rate_limit_error", message: "private provider diagnostic" } },
    }),
    "https://api.openai.com/test",
    {},
    phase,
  );
  assert.equal(httpFailure.ok, false);
  assert.equal(httpFailure.kind, "http");
  assert.equal(httpFailure.response.status, 429);
  assert.equal(httpFailure.data.error.code, "rate_limit");
  assert.deepEqual(httpFailure.failure, aiProviderFailure(phase));
  assert.equal(JSON.stringify(httpFailure.failure).includes("private provider diagnostic"), false);

  const success = await requestAiProviderJson(
    async () => response({ ok: true, status: 200, payload: { id: "file_test", output_text: "{}" } }),
    "https://api.openai.com/test",
    {},
    phase,
  );
  assert.equal(success.ok, true);
  assert.equal(success.kind, "success");
  assert.equal(success.data.id, "file_test");
}

for (const path of [
  "../supabase/functions/bethag-ai-document/index.ts",
  "../supabase/functions/bethag-ai-condominium/index.ts",
]) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  assert.ok(source.includes('import { requestAiProviderJson } from "../_shared/ai-provider-json.js"'));
  assert.ok(source.includes('requestAiProviderJson(fetch, "https://api.openai.com/v1/files"') ||
    source.includes('requestAiProviderJson(fetch,"https://api.openai.com/v1/files"'));
  assert.ok(source.includes('"upload")'));
  assert.ok(source.includes('"analysis")'));
  assert.doesNotMatch(source, /await\s+(?:upload|openaiResponse|resp)\.json\(\)/,
    "provider JSON parsing must go through the phase-aware transport helper");
  assert.ok(source.includes("transportErrorName"),
    "transport failures must retain safe server-side diagnostics");
}

const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.equal(
  packageJson.scripts.test.split("scripts/test-ai-provider-transport-failure.mjs").length - 1,
  1,
  "AI provider transport regression must be registered exactly once in npm test",
);

console.log("AI provider transport and invalid-JSON failure regression: PASS");
console.log("Upload and analysis failures retain phase-specific sanitized HTTP 502 responses: PASS");
