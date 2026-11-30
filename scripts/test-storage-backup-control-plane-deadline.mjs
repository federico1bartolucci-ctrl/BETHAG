import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fetchStorageControlPlaneWithTimeout, consumeSuccessfulControlPlaneJson } from "./storage-control-plane-request.mjs";

const backupScript = await readFile("scripts/backup-supabase-storage-to-r2.mjs", "utf8");
const restoreScript = await readFile("scripts/restore-supabase-storage-from-r2.mjs", "utf8");
const restoreLifecycle = await readFile("scripts/storage-restore-client-lifecycle.mjs", "utf8");
const packageJson = JSON.parse(await readFile("package.json", "utf8"));

assert.equal(
  (backupScript.match(/fetchStorageControlPlaneWithTimeout\(/g) || []).length,
  3,
  "bucket metadata, Bucket Lock and lifecycle preflight must all use the bounded helper",
);
assert.doesNotMatch(backupScript, /\bawait fetch\(/,
  "the backup preflight must not leave an unbounded direct Cloudflare fetch");
assert.equal(
  (backupScript.match(/^\s+consumeSuccessfulControlPlaneJson,$/gm) || []).length,
  2,
  "bucket metadata and Bucket Lock must parse JSON only after a successful HTTP status",
);
assert.equal(
  (backupScript.match(/payload: await response\.json\(\)\.catch\(\(\) => null\)/g) || []).length,
  1,
  "lifecycle JSON body parsing must remain inside the deadline",
);
assert.match(restoreLifecycle, /fetchStorageControlPlaneWithTimeout as fetchStorageRestoreMetadataWithTimeout/,
  "the restore-specific compatibility export must delegate to the shared helper");
assert.match(restoreScript, /fetchStorageRestoreMetadataWithTimeout/,
  "the restore jurisdiction lookup must continue using the shared deadline");
assert.equal(
  (packageJson.scripts.test.match(/node scripts\/test-storage-backup-control-plane-deadline\.mjs/g) || []).length,
  1,
  "the backup control-plane deadline regression must be registered exactly once",
);

let requestSignal;
await assert.rejects(
  fetchStorageControlPlaneWithTimeout((_input, init) => new Promise((_resolve, reject) => {
    requestSignal = init.signal;
    requestSignal.addEventListener(
      "abort",
      () => reject(requestSignal.reason || new Error("request aborted")),
      { once: true },
    );
  }), "https://api.cloudflare.com/client/v4/test", { headers: { Accept: "application/json" } }, 25),
  (error) => error?.code === "STORAGE_CONTROL_PLANE_HTTP_TIMEOUT" && /deadline/.test(error.message),
);
assert.ok(requestSignal?.aborted, "a stalled control-plane fetch must receive an abort signal");
console.log("PASS runtime: a stalled Cloudflare control-plane request is aborted at its deadline.");

let bodySignal;
await assert.rejects(
  fetchStorageControlPlaneWithTimeout(
    async (_input, init) => ({
      ok: true,
      json: () => new Promise((_resolve, reject) => {
        bodySignal = init.signal;
        bodySignal.addEventListener(
          "abort",
          () => reject(bodySignal.reason || new Error("response body aborted")),
          { once: true },
        );
      }),
    }),
    "https://api.cloudflare.com/client/v4/test",
    {},
    25,
    async (response) => ({ response, payload: await response.json() }),
  ),
  (error) => error?.code === "STORAGE_CONTROL_PLANE_HTTP_TIMEOUT",
);
assert.ok(bodySignal?.aborted, "a response body that stalls after headers must receive the same abort signal");
console.log("PASS runtime: a stalled Cloudflare response body is aborted at the same deadline.");


let errorBodyRead = false;
let errorBodyCancelCalls = 0;
const forbiddenResponse = {
  ok: false,
  status: 403,
  body: {
    cancel: async () => { errorBodyCancelCalls += 1; },
  },
  json: async () => {
    errorBodyRead = true;
    throw new SyntaxError("Cloudflare returned a non-JSON permission error");
  },
};
const forbiddenResult = await fetchStorageControlPlaneWithTimeout(
  async () => forbiddenResponse,
  "https://api.cloudflare.com/client/v4/test",
  {},
  100,
  consumeSuccessfulControlPlaneJson,
);
assert.equal(forbiddenResult.response.status, 403);
assert.equal(forbiddenResult.payload, null);
assert.equal(errorBodyRead, false,
  "non-2xx bucket metadata and Bucket Lock responses must preserve HTTP status without parsing the error body");
assert.equal(errorBodyCancelCalls, 1,
  "a non-2xx Fetch response body must be canceled exactly once to release the connection");
console.log("PASS runtime: non-2xx control-plane responses preserve HTTP status, skip JSON parsing, and cancel the unread body.");

const emptyErrorResponse = await fetchStorageControlPlaneWithTimeout(
  async () => ({ ok: false, status: 401, body: null, json: async () => { throw new Error("must not parse"); } }),
  "https://api.cloudflare.com/client/v4/test",
  {},
  100,
  consumeSuccessfulControlPlaneJson,
);
assert.equal(emptyErrorResponse.response.status, 401);
assert.equal(emptyErrorResponse.payload, null);
console.log("PASS runtime: empty non-2xx responses preserve status without requiring a body.");

const cancellationFailure = new Error("stream cancellation failed");
await assert.rejects(
  fetchStorageControlPlaneWithTimeout(
    async () => ({
      ok: false,
      status: 403,
      body: { cancel: async () => { throw cancellationFailure; } },
    }),
    "https://api.cloudflare.com/client/v4/test",
    {},
    100,
    consumeSuccessfulControlPlaneJson,
  ),
  (error) => error?.code === "STORAGE_CONTROL_PLANE_ERROR_BODY_CANCEL_FAILED" &&
    error.status === 403 && error.cause === cancellationFailure,
  "failure to release an unread error body must fail closed and preserve the HTTP status",
);
console.log("PASS runtime: failed non-2xx body cancellation is surfaced with the original HTTP status.");

let cancellationSignal;
await assert.rejects(
  fetchStorageControlPlaneWithTimeout(
    async (_input, init) => ({
      ok: false,
      status: 403,
      body: {
        cancel: () => new Promise((_resolve, reject) => {
          cancellationSignal = init.signal;
          cancellationSignal.addEventListener(
            "abort",
            () => reject(cancellationSignal.reason || new Error("body cancellation aborted")),
            { once: true },
          );
        }),
      },
    }),
    "https://api.cloudflare.com/client/v4/test",
    {},
    25,
    consumeSuccessfulControlPlaneJson,
  ),
  (error) => error?.code === "STORAGE_CONTROL_PLANE_HTTP_TIMEOUT",
  "body cleanup must remain inside the original control-plane deadline",
);
assert.ok(cancellationSignal?.aborted,
  "the shared request deadline must abort a stalled non-2xx body cancellation");
console.log("PASS runtime: non-2xx body cancellation remains bounded by the shared deadline.");

const expectedPayload = { success: true, result: { jurisdiction: "eu", rules: [] } };
const success = await fetchStorageControlPlaneWithTimeout(
  async (_input, init) => {
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(init.signal.aborted, false);
    return { ok: true, json: async () => expectedPayload };
  },
  "https://api.cloudflare.com/client/v4/test",
  {},
  100,
  async (response) => ({ response, payload: await response.json() }),
);
assert.deepEqual(success.payload, expectedPayload);
assert.equal(success.response.ok, true);
console.log("PASS runtime: successful control-plane responses and fully consumed JSON bodies are preserved.");

const transportFailure = new Error("connection reset");
await assert.rejects(
  fetchStorageControlPlaneWithTimeout(async () => { throw transportFailure; },
    "https://api.cloudflare.com/client/v4/test", {}, 100),
  (error) => error === transportFailure,
  "ordinary transport failures must not be mislabeled as timeouts",
);
console.log("PASS runtime: ordinary transport failures preserve their original error.");

let invalidTimeoutFetchCalled = false;
for (const timeout of [0, -1, 1.5, 120_001, Number.MAX_SAFE_INTEGER, NaN, Infinity]) {
  await assert.rejects(
    fetchStorageControlPlaneWithTimeout(async () => {
      invalidTimeoutFetchCalled = true;
      return {};
    }, "https://api.cloudflare.com/client/v4/test", {}, timeout),
    TypeError,
  );
}
assert.equal(invalidTimeoutFetchCalled, false,
  "invalid timeout values must be rejected before any network request");
console.log("PASS runtime: invalid and unbounded timeout values are rejected before fetch.");
