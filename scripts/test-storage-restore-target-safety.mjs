import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { assertSafeRestoreTarget } from "./storage-restore-target-safety.mjs";

const production = "https://prodref.supabase.co/storage/v1/s3";
const qa = "https://qaref.supabase.co/storage/v1/s3";
const recovery = "https://recoveryref.supabase.co/storage/v1/s3";
const valid = {
  sourceEndpoint: production,
  qaEndpoint: qa,
  recoveryEndpoint: recovery,
  targetBucket: "bethag-recovery",
  sourceBucket: "bethag-storage-backups",
  originalBucket: "bethag-documents",
};

// Reproduce the previous guard: it compared recovery only with Production,
// so a distinct QA project incorrectly passed as a recovery target.
assert.notEqual(new URL(production).host, new URL(qa).host);
assert.equal(new URL(production).host !== new URL(qa).host, true);
assert.throws(
  () => assertSafeRestoreTarget({ ...valid, recoveryEndpoint: qa }),
  /must not match the QA project/,
);
console.log("PASS runtime: previous source-only endpoint guard accepted QA, while the new guard rejects it.");

assert.deepEqual(assertSafeRestoreTarget(valid), { recoveryEndpoint: recovery });
assert.throws(
  () => assertSafeRestoreTarget({ ...valid, recoveryEndpoint: production }),
  /must not match the Production source project/,
);
assert.throws(
  () => assertSafeRestoreTarget({ ...valid, sourceEndpoint: qa }),
  /Production source and QA Supabase endpoints must be distinct/,
);
assert.throws(
  () => assertSafeRestoreTarget({ ...valid, qaEndpoint: undefined }),
  /SUPABASE_QA_S3_ENDPOINT/,
);
console.log("PASS runtime: recovery endpoint must be distinct from both Production and QA, and missing QA identity fails closed.");

for (const invalidEndpoint of [
  "http://recoveryref.supabase.co/storage/v1/s3",
  "https://user:secret@recoveryref.supabase.co/storage/v1/s3",
  "https://recoveryref.supabase.co/storage/v1/s3?token=unexpected",
  "https://recoveryref.supabase.co/storage/v1/s3#fragment",
  "https://recoveryref.supabase.co/storage/v1/s3/",
  "https://recoveryref.supabase.co:8443/storage/v1/s3",
  "https://recoveryref.supabase.co.evil.example/storage/v1/s3",
  "https://evil.example/storage/v1/s3",
]) {
  assert.throws(
    () => assertSafeRestoreTarget({ ...valid, recoveryEndpoint: invalidEndpoint }),
    /SUPABASE_RESTORE_S3_ENDPOINT/,
  );
}
console.log("PASS runtime: recovery endpoint rejects HTTP, credentials, query, fragment, non-canonical path, port and non-Supabase host.");

for (const targetBucket of [
  "",
  "bethag-recovery ",
  "bethag/recovery",
  "bethag\\recovery",
  "bethag-documents",
  "bethag-storage-backups",
]) {
  assert.throws(
    () => assertSafeRestoreTarget({ ...valid, targetBucket }),
    /valid names|original Supabase Storage bucket|R2 backup bucket/,
  );
}
console.log("PASS runtime: empty, padded, path-shaped, original and R2 target bucket names are rejected.");

// Reproduce the previous gap: the target guard accepted characters and
// lengths that Supabase Storage's own bucket validator rejects.
function previousTargetBucketGuard(targetBucket) {
  return typeof targetBucket === "string" && !!targetBucket &&
    targetBucket === targetBucket.trim() &&
    !targetBucket.includes("/") && !targetBucket.includes("\\");
}
assert.equal(previousTargetBucketGuard("bethag#restore"), true);
assert.throws(
  () => assertSafeRestoreTarget({ ...valid, targetBucket: "bethag#restore" }),
  /valid names/,
);
assert.throws(
  () => assertSafeRestoreTarget({ ...valid, targetBucket: "bethag%restore" }),
  /valid names/,
);
assert.throws(
  () => assertSafeRestoreTarget({ ...valid, targetBucket: "bethag[restore]" }),
  /valid names/,
);
assert.throws(
  () => assertSafeRestoreTarget({ ...valid, targetBucket: "a".repeat(101) }),
  /valid names/,
);
console.log("PASS runtime: unsupported bucket characters and names over 100 characters are rejected before restore staging or target access.");

// Preserve Supabase's actual accepted range instead of incorrectly applying
// AWS general-purpose bucket rules: Supabase currently permits 1–100 chars,
// including underscores, uppercase, spaces and its documented S3-safe set.
for (const targetBucket of [
  "x",
  "BETHAG_01",
  "bucket with spaces",
  "bucket+tag",
  "bucket'quoted",
  "a".repeat(100),
]) {
  assert.deepEqual(
    assertSafeRestoreTarget({ ...valid, targetBucket }),
    { recoveryEndpoint: recovery },
  );
}
console.log("PASS runtime: target bucket validation remains compatible with Supabase Storage's 1–100 character accepted set.");

const restoreScript = await readFile("scripts/restore-supabase-storage-from-r2.mjs", "utf8");
const packageJson = JSON.parse(await readFile("package.json", "utf8"));
assert.match(restoreScript, /SUPABASE_QA_S3_ENDPOINT/);
assert.match(restoreScript, /assertSafeRestoreTarget/);
const safetyCall = restoreScript.indexOf("assertSafeRestoreTarget({");
const cloudflareLookup = restoreScript.indexOf("await fetchStorageRestoreMetadataWithTimeout(");
const s3ClientConstruction = restoreScript.indexOf("new S3Client(");
assert.ok(safetyCall > 0 && safetyCall < cloudflareLookup,
  "Production/QA/recovery endpoint validation must precede the Cloudflare network lookup");
assert.ok(safetyCall < s3ClientConstruction,
  "Production/QA/recovery endpoint validation must precede all S3 client construction");
assert.equal(
  packageJson.scripts.test.split("test-storage-restore-target-safety.mjs").length - 1,
  1,
  "target-safety runtime regression must be registered exactly once in npm test",
);
console.log("PASS runtime: restore validates project identities and target bucket name before network/client construction; regression remains registered once in npm test.");
