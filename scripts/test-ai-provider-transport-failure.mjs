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

let fetchTimeoutSignal;
const fetchTimeout = await requestAiProviderJson(
  (_input, init) => new Promise((_resolve, reject) => {
    fetchTimeoutSignal = init.signal;
    fetchTimeoutSignal.addEventListener(
      "abort",
      () => reject(fetchTimeoutSignal.reason || new Error("provider fetch aborted")),
      { once: true },
    );
  }),
  "https://api.openai.com/test",
  {},
  "upload",
  25,
);
assert.equal(fetchTimeout.ok, false);
assert.equal(fetchTimeout.kind, "timeout");
assert.equal(fetchTimeout.error.code, "AI_PROVIDER_TIMEOUT");
assert.equal(fetchTimeout.errorName, "TimeoutError");
assert.ok(fetchTimeoutSignal?.aborted, "a stalled provider fetch must receive an abort signal");
assert.deepEqual(fetchTimeout.failure, aiProviderFailure("upload"));
console.log("PASS runtime: a stalled AI provider fetch is aborted at its per-request deadline.");

let bodyTimeoutSignal;
const bodyTimeout = await requestAiProviderJson(
  async (_input, init) => ({
    ok: true,
    status: 200,
    json: () => new Promise((_resolve, reject) => {
      bodyTimeoutSignal = init.signal;
      bodyTimeoutSignal.addEventListener(
        "abort",
        () => reject(bodyTimeoutSignal.reason || new Error("provider response body aborted")),
        { once: true },
      );
    }),
  }),
  "https://api.openai.com/test",
  {},
  "analysis",
  25,
);
assert.equal(bodyTimeout.ok, false);
assert.equal(bodyTimeout.kind, "timeout");
assert.equal(bodyTimeout.error.code, "AI_PROVIDER_TIMEOUT");
assert.ok(bodyTimeoutSignal?.aborted,
  "a provider response body that stalls after headers must receive the same abort signal");
console.log("PASS runtime: a stalled AI provider JSON body is aborted by the same deadline.");

const callerController = new AbortController();
let forwardedCallerSignal;
const callerAbortPending = requestAiProviderJson(
  (_input, init) => new Promise(() => {
    forwardedCallerSignal = init.signal;
  }),
  "https://api.openai.com/test",
  { signal: callerController.signal },
  "analysis",
  1_000,
);
const callerAbortReason = new Error("caller disconnected");
callerController.abort(callerAbortReason);
const callerAbort = await callerAbortPending;
assert.equal(callerAbort.ok, false);
assert.equal(callerAbort.kind, "aborted");
assert.equal(callerAbort.error, callerAbortReason);
assert.ok(forwardedCallerSignal?.aborted,
  "the helper must forward caller cancellation to the provider fetch");
console.log("PASS runtime: caller AbortSignal is forwarded without being replaced by the helper deadline.");

let invalidTimeoutFetchCalled = false;
for (const timeout of [0, -1, 1.5, 120_001, Number.MAX_SAFE_INTEGER, NaN, Infinity]) {
  await assert.rejects(
    requestAiProviderJson(async () => {
      invalidTimeoutFetchCalled = true;
      return response({ ok: true, status: 200, payload: {} });
    }, "https://api.openai.com/test", {}, "upload", timeout),
    TypeError,
  );
}
assert.equal(invalidTimeoutFetchCalled, false,
  "invalid timeout values must be rejected before any provider request");
console.log("PASS runtime: invalid and unbounded AI provider deadlines are rejected before fetch.");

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

console.log("AI provider transport, deadline and invalid-JSON failure regression: PASS");
console.log("Upload and analysis failures retain phase-specific sanitized HTTP 502 responses: PASS");
