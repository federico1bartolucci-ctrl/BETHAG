import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createStorageRestoreS3RequestHandlerOptions } from "./storage-restore-s3-request-handler.mjs";

const script = await readFile("scripts/restore-supabase-storage-from-r2.mjs", "utf8");
const packageJson = JSON.parse(await readFile("package.json", "utf8"));
const restoreWorkflow = await readFile(".github/workflows/storage-restore-validation.yml", "utf8");
const backupWorkflow = await readFile(".github/workflows/storage-backup-r2.yml", "utf8");

assert.match(
  script,
  /import \{ createStorageRestoreS3RequestHandlerOptions \} from "\.\/storage-restore-s3-request-handler\.mjs";/,
  "the restore entry point must use the shared bounded S3 request-handler options",
);

const r2Start = script.indexOf("createR2Client:");
const supabaseStart = script.indexOf("createSupabaseClient:");
const runStart = script.indexOf("run: async");
assert.ok(r2Start >= 0 && supabaseStart > r2Start && runStart > supabaseStart,
  "both restore S3 client factories must remain present");
assert.ok(
  script.slice(r2Start, supabaseStart).includes("requestHandler: createStorageRestoreS3RequestHandlerOptions()"),
  "the R2 source client must have bounded connection/request/socket timeouts",
);
assert.ok(
  script.slice(supabaseStart, runStart).includes("requestHandler: createStorageRestoreS3RequestHandlerOptions()"),
  "the recovery Supabase client must have bounded connection/request/socket timeouts",
);

const expected = {
  connectionTimeout: 10_000,
  requestTimeout: 30 * 60 * 1000,
  throwOnRequestTimeout: true,
  socketTimeout: 30 * 60 * 1000,
};
const options = createStorageRestoreS3RequestHandlerOptions();
assert.deepEqual(options, expected);
options.socketTimeout = 1;
options.throwOnRequestTimeout = false;
assert.deepEqual(
  createStorageRestoreS3RequestHandlerOptions(),
  expected,
  "each S3 client must receive a fresh options object that cannot inherit mutations",
);

function readSdkVersion(workflow, label) {
  const match = workflow.match(/@aws-sdk\/client-s3@(\d+)\.(\d+)\.(\d+)/);
  assert.ok(match, label + " must pin an explicit AWS S3 SDK version");
  return match.slice(1).map(Number);
}
function compareVersions(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}
const restoreSdkVersion = readSdkVersion(restoreWorkflow, "restore validation workflow");
const backupSdkVersion = readSdkVersion(backupWorkflow, "backup workflow");
assert.ok(
  compareVersions(restoreSdkVersion, [3, 910, 0]) >= 0,
  "restore workflow must use an SDK version that supports throwOnRequestTimeout",
);
assert.deepEqual(
  restoreSdkVersion,
  backupSdkVersion,
  "backup and restore workflows must use the same audited AWS S3 SDK version",
);

assert.equal(
  (packageJson.scripts.test.match(/node scripts\/test-storage-restore-s3-request-timeouts\.mjs/g) || []).length,
  1,
  "the restore S3 request-timeout regression must be registered exactly once in npm test",
);

console.log("PASS runtime contract: both R2 and recovery S3 clients use bounded connection, hard request and idle-socket timeouts.");
console.log("PASS runtime contract: restore SDK pin supports hard request timeout and matches the audited backup SDK pin.");
console.log("PASS runtime contract: restore S3 request-handler options are fresh and the regression is registered exactly once.");
