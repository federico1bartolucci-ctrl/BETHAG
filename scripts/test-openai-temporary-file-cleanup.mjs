import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { deleteTemporaryOpenAIFile } from "../supabase/functions/_shared/openai-file-cleanup.js";

let calls = 0;
let bodyCancelCalls = 0;
const success = await deleteTemporaryOpenAIFile(async (url, init) => {
  calls += 1;
  assert.equal(url, "https://api.openai.com/v1/files/file_test");
  assert.equal(init.method, "DELETE");
  assert.equal(init.headers.Authorization, "Bearer sk-test");
  assert.ok(init.signal instanceof AbortSignal);
  return {
    ok: true,
    status: 204,
    body: { cancel() { bodyCancelCalls += 1; return Promise.resolve(); } },
  };
}, "sk-test", "file_test");
assert.deepEqual(success, { ok: true, status: 204, attempts: 1 });
assert.equal(calls, 1);
assert.equal(bodyCancelCalls, 1);

calls = 0;
const alreadyMissing = await deleteTemporaryOpenAIFile(async () => {
  calls += 1;
  return { ok: false, status: 404 };
}, "sk-test", "file_missing");
assert.deepEqual(alreadyMissing, { ok: true, status: 404, attempts: 1 });
assert.equal(calls, 1);

calls = 0;
const retrySuccess = await deleteTemporaryOpenAIFile(async () => {
  calls += 1;
  return calls === 1 ? { ok: false, status: 503 } : { ok: true, status: 204 };
}, "sk-test", "file_retry");
assert.deepEqual(retrySuccess, { ok: true, status: 204, attempts: 2 });
assert.equal(calls, 2);

calls = 0;
const requestTimeoutRecovery = await deleteTemporaryOpenAIFile(async () => {
  calls += 1;
  return calls === 1 ? { ok: false, status: 408 } : { ok: true, status: 204 };
}, "sk-test", "file_request_timeout");
assert.deepEqual(requestTimeoutRecovery, { ok: true, status: 204, attempts: 2 });
assert.equal(calls, 2);
console.log("PASS runtime: HTTP 408 Request Timeout is retried once and recovers on the next attempt.");

calls = 0;
const requestTimeoutExhausted = await deleteTemporaryOpenAIFile(async () => {
  calls += 1;
  return { ok: false, status: 408 };
}, "sk-test", "file_request_timeout_exhausted");
assert.equal(requestTimeoutExhausted.ok, false);
assert.equal(requestTimeoutExhausted.status, 408);
assert.equal(requestTimeoutExhausted.attempts, 2);
assert.equal(calls, 2);

calls = 0;
const retryAfterStartedAt = Date.now();
const retryAfterSuccess = await deleteTemporaryOpenAIFile(async () => {
  calls += 1;
  return calls === 1
    ? { ok: false, status: 429, headers: new Headers({ "Retry-After": "1" }) }
    : { ok: true, status: 204 };
}, "sk-test", "file_retry_after");
assert.deepEqual(retryAfterSuccess, { ok: true, status: 204, attempts: 2 });
assert.equal(calls, 2);
assert.ok(Date.now() - retryAfterStartedAt >= 900,
  "a 429 Retry-After delta-seconds value must be honored before the second DELETE");
console.log("PASS runtime: OpenAI HTTP 429 honors Retry-After delta-seconds before retrying.");

calls = 0;
const longRetryAfter = await deleteTemporaryOpenAIFile(async () => {
  calls += 1;
  return {
    ok: false,
    status: 429,
    headers: new Headers({ "Retry-After": "60" }),
  };
}, "sk-test", "file_retry_after_over_budget");
assert.equal(longRetryAfter.ok, false);
assert.equal(longRetryAfter.status, 429);
assert.equal(longRetryAfter.attempts, 1);
assert.equal(longRetryAfter.kind, "rate-limited");
assert.equal(longRetryAfter.errorCode, "OPENAI_TEMP_FILE_DELETE_RETRY_AFTER_EXCEEDS_BUDGET");
assert.equal(longRetryAfter.retryAfterMs, 60_000);
assert.equal(calls, 1, "cleanup must not retry before a Retry-After delay that exceeds its bounded budget");

calls = 0;
const retryAfterDate = new Date(Date.now() + 60_000).toUTCString();
const dateRetryAfter = await deleteTemporaryOpenAIFile(async () => {
  calls += 1;
  return {
    ok: false,
    status: 503,
    headers: new Headers({ "Retry-After": retryAfterDate }),
  };
}, "sk-test", "file_retry_after_date");
assert.equal(dateRetryAfter.ok, false);
assert.equal(dateRetryAfter.status, 503);
assert.equal(dateRetryAfter.attempts, 1);
assert.ok(dateRetryAfter.retryAfterMs >= 50_000 && dateRetryAfter.retryAfterMs <= 60_000,
  "HTTP-date Retry-After values must be parsed and bounded");
assert.equal(calls, 1);
console.log("PASS runtime: HTTP-date Retry-After is parsed and delays beyond the cleanup budget are not retried early.");

calls = 0;
const fallbackRetryStartedAt = Date.now();
const fallbackRetry = await deleteTemporaryOpenAIFile(async () => {
  calls += 1;
  return calls === 1
    ? { ok: false, status: 429, headers: new Headers({ "Retry-After": "invalid" }) }
    : { ok: true, status: 204 };
}, "sk-test", "file_retry_after_fallback");
assert.deepEqual(fallbackRetry, { ok: true, status: 204, attempts: 2 });
assert.equal(calls, 2);
assert.ok(Date.now() - fallbackRetryStartedAt >= 200,
  "an absent or invalid HTTP 429 Retry-After must use the bounded fallback delay");
console.log("PASS runtime: HTTP 429 with an invalid Retry-After uses the bounded fallback delay.");

calls = 0;
const permanentFailure = await deleteTemporaryOpenAIFile(async () => {
  calls += 1;
  return { ok: false, status: 401 };
}, "sk-test", "file_auth");
assert.equal(permanentFailure.ok, false);
assert.equal(permanentFailure.status, 401);
assert.equal(permanentFailure.attempts, 1);
assert.equal(permanentFailure.kind, "http");
assert.equal(calls, 1);

calls = 0;
const exhaustedRetries = await deleteTemporaryOpenAIFile(async () => {
  calls += 1;
  return { ok: false, status: 503 };
}, "sk-test", "file_server");
assert.equal(exhaustedRetries.ok, false);
assert.equal(exhaustedRetries.status, 503);
assert.equal(exhaustedRetries.attempts, 2);
assert.equal(calls, 2);

calls = 0;
const networkRecovery = await deleteTemporaryOpenAIFile(async () => {
  calls += 1;
  if (calls === 1) throw new TypeError("socket failed with Authorization: Bearer sk-secret");
  return { ok: true, status: 204 };
}, "sk-test", "file_network");
assert.deepEqual(networkRecovery, { ok: true, status: 204, attempts: 2 });
assert.equal(calls, 2);

calls = 0;
const missingCredentials = await deleteTemporaryOpenAIFile(async () => {
  calls += 1;
  throw new Error("fetch must not run");
}, "", "file_missing_key");
assert.equal(missingCredentials.ok, false);
assert.equal(missingCredentials.attempts, 0);
assert.equal(calls, 0);

calls = 0;
const timeoutSignals = [];
const startedAt = Date.now();
const stalledFetch = await deleteTemporaryOpenAIFile((_url, init) => {
  calls += 1;
  timeoutSignals.push(init.signal);
  return new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason ?? new Error("aborted")), { once: true });
  });
}, "sk-test", "file_timeout", 15);
assert.equal(stalledFetch.ok, false);
assert.equal(stalledFetch.kind, "timeout");
assert.equal(stalledFetch.errorCode, "OPENAI_TEMP_FILE_DELETE_TIMEOUT");
assert.equal(stalledFetch.errorName, "TimeoutError");
assert.equal(stalledFetch.attempts, 2);
assert.equal(calls, 2);
assert.ok(timeoutSignals.every((signal) => signal.aborted));
assert.ok(Date.now() - startedAt < 1_000, "two stalled attempts must remain bounded");
assert.equal(stalledFetch.error.includes("sk-secret"), false);
console.log("PASS runtime: stalled OpenAI DELETE requests are aborted and retried within bounded per-attempt deadlines.");

calls = 0;
const hangingBodyCancellation = await deleteTemporaryOpenAIFile(async () => {
  calls += 1;
  return {
    ok: true,
    status: 204,
    body: { cancel: () => new Promise(() => {}) },
  };
}, "sk-test", "file_hanging_body", 15);
assert.deepEqual(hangingBodyCancellation, { ok: true, status: 204, attempts: 1 });
assert.equal(calls, 1);
console.log("PASS runtime: an unused DELETE response body cannot hold the cleanup operation open.");

calls = 0;
let invalidTimeoutFetchCalled = false;
for (const timeout of [0, -1, 1.5, 30_001, Number.MAX_SAFE_INTEGER, NaN, Infinity]) {
  await assert.rejects(
    deleteTemporaryOpenAIFile(async () => {
      invalidTimeoutFetchCalled = true;
      return { ok: true, status: 204 };
    }, "sk-test", "file_invalid_timeout", timeout),
    TypeError,
  );
}
assert.equal(invalidTimeoutFetchCalled, false);
console.log("PASS runtime: invalid and unbounded cleanup deadlines are rejected before fetch.");

for (const path of [
  "../supabase/functions/bethag-ai-document/index.ts",
  "../supabase/functions/bethag-ai-condominium/index.ts",
]) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  assert.ok(source.includes('import { deleteTemporaryOpenAIFile } from "../_shared/openai-file-cleanup.js"'));
  assert.match(source, /deleteTemporaryOpenAIFile\(fetch,\s*(?:openai|openaiKey),\s*id\)/);
  assert.match(source, /finally\s*\{/);
  assert.doesNotMatch(source, /fetch\(\s*"https:\/\/api\.openai\.com\/v1\/files\/"/,
    "temporary-file DELETE must use the bounded shared helper");
  assert.match(source, /cleanup\.errorCode/);
  assert.match(source, /cleanup\.errorName/);
}

const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.equal(
  packageJson.scripts.test.split("scripts/test-openai-temporary-file-cleanup.mjs").length - 1,
  1,
  "temporary OpenAI cleanup regression must be registered exactly once in npm test",
);
console.log("OpenAI temporary-file cleanup runtime regression: success, 404, retry, permanent failure, network recovery, timeout and handler wiring: PASS");
