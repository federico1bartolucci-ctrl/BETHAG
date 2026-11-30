import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { withStorageRestoreClientLifecycle, fetchStorageRestoreMetadataWithTimeout } from "./storage-restore-client-lifecycle.mjs";

const script = await readFile("scripts/restore-supabase-storage-from-r2.mjs", "utf8");
const packageJson = JSON.parse(await readFile("package.json", "utf8"));

assert.match(script, /withStorageRestoreClientLifecycle/);
assert.match(script, /fetchStorageRestoreMetadataWithTimeout\(\s*fetch,\s*metadataUrl,/, "the Cloudflare jurisdiction lookup must use the bounded fetch helper");
assert.ok(script.includes("metadata: await response.json().catch(() => null)"), "the response body must be consumed inside the bounded request lifecycle");
assert.match(script, /createR2Client:\s*\(\)\s*=>\s*new S3Client/);
assert.match(script, /createSupabaseClient:\s*apply\s*\?\s*\(\)\s*=>\s*new S3Client/);
assert.doesNotMatch(script, /\b(?:r2|supabase)\??\.destroy\(/);
assert.ok(
  script.indexOf("console.log(JSON.stringify(summary") > script.indexOf("const summary = await withStorageRestoreClientLifecycle"),
  "the restore success summary must be emitted only after lifecycle cleanup completes",
);
assert.equal(
  (packageJson.scripts.test.match(/node scripts\/test-storage-restore-client-lifecycle\.mjs/g) || []).length,
  1,
  "the restore client lifecycle regression must be registered exactly once in npm test",
);

function fakeClient(name, events, destroyError) {
  return {
    async send() { return { ok: true }; },
    async destroy() {
      events.push("destroy:" + name);
      if (destroyError) throw destroyError;
    },
  };
}

// Dry-run owns only the R2 client and closes it after successful work.
{
  const events = [];
  const result = await withStorageRestoreClientLifecycle({
    createR2Client: () => fakeClient("r2", events),
    run: async ({ r2, supabase }) => {
      assert.ok(r2);
      assert.equal(supabase, undefined);
      events.push("run");
      return "dry-run";
    },
  });
  assert.equal(result, "dry-run");
  assert.deepEqual(events, ["run", "destroy:r2"]);
}

// Apply owns both clients and attempts cleanup in reverse construction order.
{
  const events = [];
  await withStorageRestoreClientLifecycle({
    createR2Client: () => fakeClient("r2", events),
    createSupabaseClient: () => fakeClient("supabase", events),
    run: async ({ r2, supabase }) => {
      assert.ok(r2 && supabase);
      events.push("run");
    },
  });
  assert.deepEqual(events, ["run", "destroy:supabase", "destroy:r2"]);
}

// A restore failure remains the primary error when cleanup succeeds.
{
  const events = [];
  const failure = new Error("manifest integrity failed");
  await assert.rejects(
    withStorageRestoreClientLifecycle({
      createR2Client: () => fakeClient("r2", events),
      createSupabaseClient: () => fakeClient("supabase", events),
      run: async () => { throw failure; },
    }),
    (error) => error === failure,
  );
  assert.deepEqual(events, ["destroy:supabase", "destroy:r2"]);
}

// If recovery-client construction fails, the already-created R2 client is still closed.
{
  const events = [];
  const failure = new Error("recovery client construction failed");
  await assert.rejects(
    withStorageRestoreClientLifecycle({
      createR2Client: () => fakeClient("r2", events),
      createSupabaseClient: () => { throw failure; },
      run: async () => { assert.fail("restore work must not start"); },
    }),
    (error) => error === failure,
  );
  assert.deepEqual(events, ["destroy:r2"]);
}

// A failing Supabase destroy must not prevent the R2 destroy attempt.
{
  const events = [];
  const supabaseCleanupFailure = new Error("supabase destroy failed");
  await assert.rejects(
    withStorageRestoreClientLifecycle({
      createR2Client: () => fakeClient("r2", events),
      createSupabaseClient: () => fakeClient("supabase", events, supabaseCleanupFailure),
      run: async () => { events.push("run"); },
    }),
    (error) => error instanceof AggregateError &&
      error.errors.length === 1 &&
      error.errors[0].cause === supabaseCleanupFailure,
  );
  assert.deepEqual(events, ["run", "destroy:supabase", "destroy:r2"]);
}

// Both cleanup attempts run and both failures remain inspectable.
{
  const events = [];
  const operationFailure = new Error("restore operation failed");
  const supabaseCleanupFailure = new Error("supabase destroy failed");
  const r2CleanupFailure = new Error("r2 destroy failed");
  await assert.rejects(
    withStorageRestoreClientLifecycle({
      createR2Client: () => fakeClient("r2", events, r2CleanupFailure),
      createSupabaseClient: () => fakeClient("supabase", events, supabaseCleanupFailure),
      run: async () => { throw operationFailure; },
    }),
    (error) => error instanceof AggregateError &&
      error.cause === operationFailure &&
      error.errors.length === 3 &&
      error.errors[0] === operationFailure &&
      error.errors[1].cause === supabaseCleanupFailure &&
      error.errors[2].cause === r2CleanupFailure,
  );
  assert.deepEqual(events, ["destroy:supabase", "destroy:r2"]);
}

// A cleanup failure after successful work prevents a false success result.
{
  const events = [];
  const cleanupFailure = new Error("r2 destroy failed");
  await assert.rejects(
    withStorageRestoreClientLifecycle({
      createR2Client: () => fakeClient("r2", events, cleanupFailure),
      run: async () => { events.push("run"); return "must-not-be-reported"; },
    }),
    (error) => error instanceof AggregateError &&
      error.errors.length === 1 &&
      error.errors[0].cause === cleanupFailure,
  );
  assert.deepEqual(events, ["run", "destroy:r2"]);
}

console.log("PASS: R2 restore S3 clients are cleaned up after success, operation failure, and recovery-client construction failure.");
console.log("PASS: R2 restore attempts every client cleanup and never reports success when cleanup fails.");


// The Cloudflare control-plane lookup must not hang indefinitely before S3 clients exist.
let observedSignal;
await assert.rejects(
  fetchStorageRestoreMetadataWithTimeout((_input, init) => new Promise((_resolve, reject) => {
    observedSignal = init.signal;
    observedSignal.addEventListener("abort", () => reject(observedSignal.reason || new Error("aborted")), { once: true });
  }), "https://api.cloudflare.com/client/v4/test", { headers: { Accept: "application/json" } }, 20),
  (error) => error?.code === "STORAGE_CONTROL_PLANE_HTTP_TIMEOUT" && /deadline/.test(error.message),
);
assert.ok(observedSignal?.aborted, "the stalled jurisdiction request must receive an abort signal");
console.log("PASS runtime: a stalled Cloudflare R2 jurisdiction lookup is aborted at the configured deadline.");

const expectedResponse = { ok: true, status: 200 };
const successResponse = await fetchStorageRestoreMetadataWithTimeout(async (_input, init) => {
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(init.signal.aborted, false);
  return expectedResponse;
}, "https://api.cloudflare.com/client/v4/test", {}, 100);
assert.equal(successResponse, expectedResponse, "successful metadata responses must pass through unchanged");
console.log("PASS runtime: a jurisdiction response received before the deadline is preserved.");

// A response whose headers arrive promptly must still be bounded while its JSON body is read.
let bodyReadSignal;
const bodyTimeoutError = await (async () => {
  try {
    await fetchStorageRestoreMetadataWithTimeout(
      async (_input, init) => ({
        ok: true,
        json: () => new Promise((_resolve, reject) => {
          bodyReadSignal = init.signal;
          bodyReadSignal.addEventListener(
            "abort",
            () => reject(bodyReadSignal.reason || new Error("body read aborted")),
            { once: true },
          );
        }),
      }),
      "https://api.cloudflare.com/client/v4/test",
      {},
      20,
      async (response) => ({
        metadataResponse: response,
        metadata: await response.json().catch(() => null),
      }),
    );
    return null;
  } catch (error) {
    return error;
  }
})();
assert.equal(bodyTimeoutError?.code, "STORAGE_CONTROL_PLANE_HTTP_TIMEOUT");
assert.ok(bodyReadSignal?.aborted, "a stalled response body must receive the same abort signal");
console.log("PASS runtime: a response body that stalls after headers is aborted at the same jurisdiction deadline.");

const expectedMetadata = { success: true, result: { jurisdiction: "eu" } };
const consumed = await fetchStorageRestoreMetadataWithTimeout(
  async () => ({ ok: true, json: async () => expectedMetadata }),
  "https://api.cloudflare.com/client/v4/test",
  {},
  100,
  async (response) => ({
    metadataResponse: response,
    metadata: await response.json().catch(() => null),
  }),
);
assert.deepEqual(consumed.metadata, expectedMetadata);
assert.equal(consumed.metadataResponse.ok, true);
console.log("PASS runtime: jurisdiction JSON is fully consumed and returned before the shared deadline.");


const transportFailure = new Error("connection reset");
await assert.rejects(
  fetchStorageRestoreMetadataWithTimeout(async () => { throw transportFailure; }, "https://api.cloudflare.com/client/v4/test", {}, 100),
  (error) => error === transportFailure,
  "ordinary transport failures must remain unchanged",
);
console.log("PASS runtime: ordinary transport failures are not mislabeled as timeouts.");

let invalidTimeoutFetchCalled = false;
for (const invalid of [0, -1, 1.5, 120001, Number.MAX_SAFE_INTEGER, NaN, Infinity]) {
  await assert.rejects(
    fetchStorageRestoreMetadataWithTimeout(async () => {
      invalidTimeoutFetchCalled = true;
      return {};
    }, "https://example.test", {}, invalid),
    TypeError,
  );
}
assert.equal(invalidTimeoutFetchCalled, false, "invalid timeout values must be rejected before fetch");
console.log("PASS runtime: invalid or unbounded jurisdiction timeout values are rejected before network access.");
