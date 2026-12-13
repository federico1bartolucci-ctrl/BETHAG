import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { assertRestoreTargetEmpty } from "./storage-restore-target-empty.mjs";

const script = await readFile("scripts/restore-supabase-storage-from-r2.mjs", "utf8");
const targetPreflight = await readFile("scripts/storage-restore-target-empty.mjs", "utf8");
const targetInventory = await readFile("scripts/storage-restore-target-inventory.mjs", "utf8");
const sourceStaging = await readFile("scripts/storage-restore-staging.mjs", "utf8");
const manifestStore = await readFile("scripts/storage-restore-manifest-store.mjs", "utf8");
const targetSafety = await readFile("scripts/storage-restore-target-safety.mjs", "utf8");
const packageJson = JSON.parse(await readFile("package.json", "utf8"));
assert.match(manifestStore, /bethag-storage-backup\/v1/);
assert.match(script, /--dry-run/);
assert.match(script, /--apply/);
assert.match(script, /RESTORE_CONFIRM_TARGET/);
assert.match(script, /targetBucket === sourceBucket/);
assert.match(script, /SUPABASE_RESTORE_S3_ENDPOINT/);
assert.ok(script.includes('import { buildCloudflareR2Endpoint, normalizeCloudflareR2AccountId, normalizeCloudflareR2Jurisdiction } from "./storage-r2-endpoint.mjs";'));
assert.ok(script.includes('normalizeCloudflareR2AccountId(required("R2_ACCOUNT_ID"))'));
assert.ok(script.includes('normalizeCloudflareR2Jurisdiction(metadata.result.jurisdiction)'));
assert.ok(script.includes('buildCloudflareR2Endpoint(accountId, jurisdiction)'));
assert.match(script, /SUPABASE_QA_S3_ENDPOINT/);
assert.match(script, /assertSafeRestoreTarget/);
assert.match(targetSafety, /recovery\.origin === qa\.origin/);
assert.match(targetSafety, /recovery\.origin === source\.origin/);
assert.match(targetSafety, /source\.origin === qa\.origin/);
assert.match(script, /target_preflight: apply/);
assert.match(script, /MATCHING_PARTIAL_RESTORE_VERIFIED/);
assert.match(script, /RESTORE_VERIFIED/);
const clientLifecycle = await readFile("scripts/storage-restore-client-lifecycle.mjs", "utf8");
assert.match(clientLifecycle, /destroyClient\(supabase, "Supabase restore", cleanupErrors\)/);
assert.match(clientLifecycle, /destroyClient\(r2, "R2", cleanupErrors\)/);
assert.match(script, /SUPABASE_RESTORE_S3_ACCESS_KEY_ID/);
assert.match(targetSafety, /separate Supabase project|Production source and QA Supabase endpoints must be distinct/);
assert.match(targetSafety, /original Supabase Storage bucket/);
assert.match(script, /inspectExistingRestoreTarget/);
assert.match(script, /restoreMissingObjects/);
assert.match(script, /assertRestoreTargetComplete/);
assert.match(targetPreflight, /Restore target bucket is not empty/);
assert.match(targetInventory, /NextContinuationToken/);
assert.match(targetInventory, /export async function readBodyDigest/);
assert.doesNotMatch(targetInventory, /readBodyBytes|transformToByteArray/,
  "target inventory verification must not buffer complete Storage objects");
assert.match(script, /readBodyDigest/);
assert.match(script, /createRestoreManifestStore/);
assert.match(script, /manifestStore\.objectCount/);
assert.doesNotMatch(script, /bodyBytes|transformToByteArray|manifest\.objects/);
assert.match(manifestStore, /metadata\?\.sha256/);
assert.match(manifestStore, /Manifest contains duplicate source object keys/);
assert.match(manifestStore, /isValidSupabaseStorageObjectKey\(entry\.key\)/);
assert.match(manifestStore, /DatabaseSync/);
assert.match(manifestStore, /CREATE TABLE staged_paths/);
assert.match(manifestStore, /JOIN manifest_objects m ON m\.ordinal = s\.ordinal/);
assert.doesNotMatch(manifestStore, /UPDATE manifest_objects SET staged_path/);
assert.match(manifestStore, /for await \(const chunk of toReadableBody\(body\)\)/);
assert.match(targetInventory, /manifestStore\.getObjectByKey/);
assert.match(targetInventory, /iterateRestoreTargetObjects/);
assert.match(sourceStaging, /manifestStore\.iterateObjects/);
assert.match(targetInventory, /repeated a continuation token/);
assert.match(targetInventory, /truncated but omitted its continuation token/);
assert.match(targetInventory, /duplicate object key/);
assert.match(targetInventory, /unexpected object/);
assert.match(targetInventory, /read-after-write SHA-256\/size verification/);
assert.match(targetInventory, /isValidSupabaseStorageObjectKey\(item\.key\)/);
assert.match(script, /stageVerifiedRestoreObjects/);
assert.match(script, /readStagedRestoreObjects/);
assert.match(sourceStaging, /Bucket: bucket/);
assert.match(sourceStaging, /Blob integrity verification failed/);
assert.match(sourceStaging, /createHash\("sha256"\)/);
assert.match(sourceStaging, /pipeline\(source, meter, createWriteStream/);
assert.match(sourceStaging, /mode: 0o600/);
assert.match(sourceStaging, /statfs\(tempRoot\)/);
assert.match(targetInventory, /for await \(const entry of verifiedObjects\)/);
assert.match(targetInventory, /Body: body \?\? bytes/);
assert.equal(packageJson.scripts.test.split("test-storage-restore-staging.mjs").length - 1, 1);
assert.equal(packageJson.scripts.test.split("test-storage-restore-manifest-store.mjs").length - 1, 1);
assert.equal(packageJson.scripts.test.split("test-storage-restore-resume.mjs").length - 1, 1);
assert.match(manifestStore, /entry\.blob_key\.slice\(OBJECT_PREFIX\.length\)\.split\("\/"\)\[0\] !== entry\.sha256/);
assert.match(script, /PutObjectCommand/);
assert.match(targetInventory, /new PutObjectCommand/);
assert.match(script, /writes_performed: apply \? restoreStats\.written : 0/);
assert.match(script, /if \(apply\)/);
assert.doesNotMatch(script, /DeleteObjectCommand|DeleteObjectsCommand/);

assert.match(script, /createSupabaseClient:\s*apply\s*\?\s*\(\)\s*=>\s*new S3Client/);
assert.match(script, /withStorageRestoreClientLifecycle/);
assert.doesNotMatch(script, /\b(?:r2|supabase)\??\.destroy\(/);

console.log("PASS: BETHAG R2 Storage restore safety contract");

class FakeListObjectsV2Command {
  constructor(input) {
    this.input = input;
  }
}

function fakeListingClient(page) {
  const requests = [];
  return {
    requests,
    async send(command) {
      requests.push(command.input);
      return page;
    },
  };
}

// Reproduce the previous bug: folder-marker keys were filtered out and the
// restore target was incorrectly treated as empty.
const legacyFolderMarkerInventory = [{ Key: "empty-folder/" }]
  .filter((item) => item.Key && !item.Key.endsWith("/"));
assert.deepEqual(legacyFolderMarkerInventory, [],
  "the previous target listing incorrectly ignored an S3 folder-marker object");

const emptyTargetClient = fakeListingClient({ IsTruncated: false, Contents: [] });
assert.equal(
  await assertRestoreTargetEmpty(emptyTargetClient, "recovery-bucket", FakeListObjectsV2Command),
  true,
);
assert.deepEqual(emptyTargetClient.requests, [{ Bucket: "recovery-bucket", MaxKeys: 1 }]);

for (const existingObject of [
  { Key: "documents/invoice.pdf" },
  { Key: "empty-folder/" },
]) {
  const client = fakeListingClient({ IsTruncated: false, Contents: [existingObject] });
  await assert.rejects(
    () => assertRestoreTargetEmpty(client, "recovery-bucket", FakeListObjectsV2Command),
    /Restore target bucket is not empty/,
    "any object key, including a folder marker, must block an initial restore",
  );
}

for (const malformedPage of [
  null,
  { Contents: [] },
  { IsTruncated: false },
  { IsTruncated: true, Contents: [] },
  { IsTruncated: false, Contents: [], KeyCount: 1 },
  { IsTruncated: false, Contents: "not-an-array" },
  { IsTruncated: false, Contents: [{}] },
]) {
  await assert.rejects(
    () => assertRestoreTargetEmpty(fakeListingClient(malformedPage), "recovery-bucket", FakeListObjectsV2Command),
    /not empty|malformed|valid key|inconsistent KeyCount|omitted both Contents and KeyCount/,
  );
}

assert.doesNotMatch(script, /assertRestoreTargetEmpty\(supabase, targetBucket/);
assert.doesNotMatch(script, /return items\.filter\(\(item\) => item\.Key && !item\.Key\.endsWith\("\/"\)\)/);

console.log("PASS: R2 restore target folder markers remain non-empty and block unsafe restore.");
