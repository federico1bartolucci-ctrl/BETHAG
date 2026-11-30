import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { createBackupDiskState } from "./storage-backup-disk-state.mjs";

const state = await createBackupDiskState();
let manifest;
try {
  const now = Date.now();
  const targetHash = createHash("sha256").update("target-blob").digest("hex");
  state.beginExistingBlobIndex();

  for (let index = 0; index < 5000; index += 1) {
    const hash = createHash("sha256").update("existing-" + index).digest("hex");
    state.addExistingBlob(hash, "backups/objects/" + hash + "/snapshot-" + index, now - index);
  }
  state.addExistingBlob(targetHash, "backups/objects/" + targetHash + "/older", now - 60_000);
  state.addExistingBlob(targetHash, "backups/objects/" + targetHash + "/newer", now - 1_000);
  state.finishExistingBlobIndex();

  const recent = state.findRecentBlob(targetHash, now, 30_000);
  assert.equal(recent.Key, "backups/objects/" + targetHash + "/newer");
  assert.equal(recent.LastModified.getTime(), now - 1_000);
  assert.equal(state.findRecentBlob(targetHash, now, 500), null,
    "a blob outside the refresh window must not be reused");

  await state.appendManifestEntry({
    key: "condominium-a/a.pdf",
    blob_key: "backups/objects/" + targetHash + "/newer",
    size: 12,
    sha256: targetHash,
    etag: '"source-etag"',
    last_modified: "2026-11-30T12:00:00.000Z",
    content_type: "application/pdf",
    metadata: {},
  });
  await state.appendManifestEntry({
    key: "condominium-a/b.pdf",
    blob_key: "backups/objects/" + targetHash + "/newer",
    size: 12,
    sha256: targetHash,
    etag: null,
    last_modified: "2026-11-30T12:01:00.000Z",
    content_type: "application/pdf",
    metadata: { origin: "test" },
  });

  manifest = await state.writeManifest({
    snapshotId: "20261130-120000Z",
    createdAt: "2026-11-30T12:00:00.000Z",
    sourceBucket: "bethag-documents",
  });
  assert.equal(manifest.objectCount, 2);
  assert.equal(state.manifestCount, 2);
  assert.equal(manifest.sha256.length, 64);

  const bytes = await readFile(manifest.path);
  assert.equal(bytes.length, manifest.size);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), manifest.sha256);
  const parsed = JSON.parse(bytes.toString("utf8"));
  assert.equal(parsed.format, "bethag-storage-backup/v1");
  assert.equal(parsed.object_count, 2);
  assert.deepEqual(parsed.objects.map((item) => item.key), [
    "condominium-a/a.pdf",
    "condominium-a/b.pdf",
  ]);
} finally {
  await state.close();
}
await assert.rejects(stat(manifest.path), /ENOENT/,
  "temporary SQLite and manifest files must be removed after close");

const script = await readFile("scripts/backup-supabase-storage-to-r2.mjs", "utf8");
assert.match(script, /import \{ createBackupDiskState \} from "\.\/storage-backup-disk-state\.mjs"/);
assert.match(script, /for await \(const listed of iterateStorageObjects/);
assert.match(script, /backupDiskState\.findRecentBlob/);
assert.match(script, /backupDiskState\.appendManifestEntry/);
assert.match(script, /backupDiskState\.writeManifest/);
assert.match(script, /createReadStream\(manifest\.path\)/);
assert.match(script, /readAndVerifyBlobBody\(verified\.Body, manifest\.sha256, manifest\.size/);
for (const retainedArray of [
  "const sourceObjects =",
  "const existingBlobObjects =",
  "const sourceObjectsAfter =",
  "const blobsByHash = new Map",
  "const manifestObjects =",
  "const manifestBytes =",
]) {
  assert.ok(!script.includes(retainedArray), "production backup must not retain " + retainedArray);
}
assert.ok(!script.includes("listAllStorageObjects"),
  "production backup must use page-streaming inventories rather than the array collector");

console.log("PASS runtime: existing R2 blob index is disk-backed and returns the newest reusable blob.");
console.log("PASS runtime: manifest entries are spooled to disk and emitted as the unchanged v1 JSON shape.");
console.log("PASS runtime: manifest upload/read-back uses bounded streaming and SHA-256 verification.");
console.log("PASS runtime: temporary database and manifest files are removed after success.");
console.log("PASS runtime: production backup no longer retains source, destination, blob-map or manifest arrays.");
