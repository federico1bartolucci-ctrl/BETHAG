import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { withStorageBackupClientLifecycle } from "./storage-backup-client-lifecycle.mjs";

const script = await readFile("scripts/backup-supabase-storage-to-r2.mjs", "utf8");

function fakeClient(name, onDestroy, destroyError) {
  return {
    destroy() {
      onDestroy(name);
      if (destroyError) throw destroyError;
    },
  };
}

const successDestroyed = [];
const success = await withStorageBackupClientLifecycle({
  source: fakeClient("source", (name) => successDestroyed.push(name)),
  createDestination: () => fakeClient("destination", (name) => successDestroyed.push(name)),
  run: async ({ source, destination }) => {
    assert.ok(source);
    assert.ok(destination);
    return "backup-complete";
  },
});
assert.equal(success, "backup-complete");
assert.deepEqual(successDestroyed, ["destination", "source"]);

const failureDestroyed = [];
const operationError = new Error("simulated R2 upload failure");
await assert.rejects(
  () => withStorageBackupClientLifecycle({
    source: fakeClient("source", (name) => failureDestroyed.push(name)),
    createDestination: () => fakeClient("destination", (name) => failureDestroyed.push(name)),
    run: async () => { throw operationError; },
  }),
  (error) => error === operationError,
);
assert.deepEqual(failureDestroyed, ["destination", "source"]);

const constructorFailureDestroyed = [];
const destinationConstructorError = new Error("simulated destination client construction failure");
await assert.rejects(
  () => withStorageBackupClientLifecycle({
    source: fakeClient("source", (name) => constructorFailureDestroyed.push(name)),
    createDestination: () => { throw destinationConstructorError; },
    run: async () => assert.fail("operation must not run when destination construction fails"),
  }),
  (error) => error === destinationConstructorError,
);
assert.deepEqual(constructorFailureDestroyed, ["source"]);

const cleanupFailureDestroyed = [];
const sourceCleanupError = new Error("source destroy failed");
const destinationCleanupError = new Error("destination destroy failed");
const primaryError = new Error("primary backup failure");
await assert.rejects(
  () => withStorageBackupClientLifecycle({
    source: fakeClient("source", (name) => cleanupFailureDestroyed.push(name), sourceCleanupError),
    createDestination: () => fakeClient("destination", (name) => cleanupFailureDestroyed.push(name), destinationCleanupError),
    run: async () => { throw primaryError; },
  }),
  (error) => error === primaryError,
);
assert.deepEqual(cleanupFailureDestroyed, ["destination", "source"]);
assert.deepEqual(
  primaryError.storageBackupCleanupErrors.map((item) => item.name),
  ["destination", "source"],
);
assert.deepEqual(
  primaryError.storageBackupCleanupErrors.map((item) => item.error),
  [destinationCleanupError, sourceCleanupError],
);

const successfulCleanupFailureDestroyed = [];
await assert.rejects(
  () => withStorageBackupClientLifecycle({
    source: fakeClient("source", (name) => successfulCleanupFailureDestroyed.push(name), sourceCleanupError),
    createDestination: () => fakeClient("destination", (name) => successfulCleanupFailureDestroyed.push(name), destinationCleanupError),
    run: async () => "operation-finished",
  }),
  (error) => error instanceof AggregateError && error.errors.length === 2,
);
assert.deepEqual(successfulCleanupFailureDestroyed, ["destination", "source"]);

assert.match(script, /withStorageBackupClientLifecycle\(/);
assert.match(script, /createDestination:\s*\(\)\s*=>\s*new S3Client\(/);
assert.match(script, /run:\s*async\s*\(\{\s*source,\s*destination\s*\}\)\s*=>/);
assert.doesNotMatch(script, /source\.destroy\(\)|destination\.destroy\(\)/);
assert.match(script, /storageBackupCleanupErrors/);
assert.match(script, /let successSummary;/);
assert.match(script, /successSummary = \{/);
assert.match(script, /console\.log\(JSON\.stringify\(successSummary, null, 2\)\)/);

console.log("PASS: Storage backup S3 clients are destroyed after success, operation failure, and destination-construction failure.");
