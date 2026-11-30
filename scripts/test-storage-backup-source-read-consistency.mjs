import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  createConditionalSourceGetObjectInput,
  assertSourceObjectReadMatches,
} from "./storage-backup-source-read-consistency.mjs";

const script = await readFile("scripts/backup-supabase-storage-to-r2.mjs", "utf8");
const packageJson = JSON.parse(await readFile("package.json", "utf8"));

const listed = {
  ETag: '"source-etag-v1"',
  LastModified: new Date("2026-11-30T10:00:00.000Z"),
  Size: 12,
};
const digestRead = {
  ETag: '"source-etag-v1"',
  LastModified: new Date("2026-11-30T10:00:00.000Z"),
  ContentLength: 12,
  VersionId: "version-1",
};
const uploadRead = {
  ETag: '"source-etag-v1"',
  LastModified: new Date("2026-11-30T10:00:00.000Z"),
  ContentLength: 12,
  VersionId: "version-1",
};

const firstGet = createConditionalSourceGetObjectInput("bethag-documents", "workspace/file.pdf", listed);
assert.deepEqual(firstGet, {
  Bucket: "bethag-documents",
  Key: "workspace/file.pdf",
  IfMatch: '"source-etag-v1"',
});
assert.equal(assertSourceObjectReadMatches(listed, digestRead, "workspace/file.pdf"), true);

const secondGet = createConditionalSourceGetObjectInput("bethag-documents", "workspace/file.pdf", digestRead);
assert.deepEqual(secondGet, {
  Bucket: "bethag-documents",
  Key: "workspace/file.pdf",
  VersionId: "version-1",
  IfMatch: '"source-etag-v1"',
});
assert.equal(assertSourceObjectReadMatches(digestRead, uploadRead, "workspace/file.pdf"), true);

// Reproduce the old same-size replacement gap. The former second GET had no
// condition, so a replacement with the same ContentLength passed its size check.
const replacement = {
  ETag: '"source-etag-v2"',
  LastModified: new Date("2026-11-30T10:01:00.000Z"),
  ContentLength: 12,
  VersionId: "version-2",
};
const oldUnconditionalGet = { Bucket: "bethag-documents", Key: "workspace/file.pdf" };
assert.equal(oldUnconditionalGet.IfMatch, undefined);
assert.equal(Number(replacement.ContentLength), Number(digestRead.ContentLength));
async function fakeGetObject(input, currentObject) {
  if (input.IfMatch && input.IfMatch !== currentObject.ETag) {
    const error = new Error("Precondition Failed");
    error.$metadata = { httpStatusCode: 412 };
    throw error;
  }
  return currentObject;
}
let legacyPutCalls = 0;
const legacyUploadRead = await fakeGetObject(oldUnconditionalGet, replacement);
if (Number(legacyUploadRead.ContentLength) === Number(digestRead.ContentLength)) legacyPutCalls += 1;
assert.equal(legacyPutCalls, 1,
  "the previous unconditional same-size read would have proceeded to PutObject");
console.log("PASS runtime: previous unconditional same-size source replacement is reproduced.");

// Model the production order: conditional GET, metadata comparison, then PutObject.
let putCalls = 0;
async function guardedUpload(input, currentObject) {
  const uploadReadResult = await fakeGetObject(input, currentObject);
  assertSourceObjectReadMatches(digestRead, uploadReadResult, "workspace/file.pdf");
  putCalls += 1;
}
await assert.rejects(
  guardedUpload(secondGet, replacement),
  (error) => error?.$metadata?.httpStatusCode === 412,
);
assert.equal(putCalls, 0, "a source replacement must be rejected before the content-addressed blob is written");
console.log("PASS runtime: conditional If-Match rejects a same-size replacement before R2 upload.");

// Even if an S3-compatible endpoint ignores the condition, returned metadata
// is compared before the upload path is allowed to continue.
assert.throws(
  () => assertSourceObjectReadMatches(digestRead, replacement, "workspace/file.pdf"),
  (error) => error?.code === "STORAGE_SOURCE_OBJECT_CHANGED_DURING_BACKUP",
);
console.log("PASS runtime: a provider that returns changed source metadata is rejected before upload.");

// LastModified is the fail-closed validator only when the listing has no ETag.
const noEtagListed = {
  LastModified: new Date("2026-11-30T10:00:00.000Z"),
  Size: 12,
};
const lastModifiedCondition = createConditionalSourceGetObjectInput(
  "bethag-documents", "workspace/no-etag.pdf", noEtagListed,
);
assert.equal(lastModifiedCondition.IfUnmodifiedSince.toISOString(), "2026-11-30T10:00:00.000Z");
assert.equal(lastModifiedCondition.IfMatch, undefined);
assert.throws(
  () => assertSourceObjectReadMatches(
    noEtagListed,
    { LastModified: new Date("2026-11-30T10:01:00.000Z"), ContentLength: 12 },
    "workspace/no-etag.pdf",
  ),
  (error) => error?.code === "STORAGE_SOURCE_OBJECT_CHANGED_DURING_BACKUP",
);
console.log("PASS runtime: LastModified fallback rejects a changed source when ETag is unavailable.");

// Pin an explicit S3 VersionId as well as the ETag when the provider supplies one.
const versionedCondition = createConditionalSourceGetObjectInput(
  "bethag-documents",
  "workspace/versioned.pdf",
  { ETag: '"etag-v3"', VersionId: "version-3", LastModified: listed.LastModified },
);
assert.equal(versionedCondition.VersionId, "version-3");
assert.equal(versionedCondition.IfMatch, '"etag-v3"');
assert.throws(
  () => assertSourceObjectReadMatches(
    { ETag: '"etag-v3"', VersionId: "version-3", ContentLength: 12 },
    { ETag: '"etag-v3"', VersionId: "version-4", ContentLength: 12 },
    "workspace/versioned.pdf",
  ),
  (error) => error?.code === "STORAGE_SOURCE_OBJECT_CHANGED_DURING_BACKUP",
);
console.log("PASS runtime: VersionId changes are rejected even when ETag and size are unchanged.");

// Production wiring must pin both source reads and compare the second read
// before PutObject; the regression itself remains in the normal npm test suite.
assert.ok(script.includes('import { createConditionalSourceGetObjectInput, assertSourceObjectReadMatches } from "./storage-backup-source-read-consistency.mjs";'));
assert.equal((script.match(/createConditionalSourceGetObjectInput\(/g) || []).length, 2);
assert.match(script, /assertSourceObjectReadMatches\(listed, result, listed\.Key\)/);
assert.match(script, /assertSourceObjectReadMatches\(result, uploadSource, listed\.Key\)/);
assert.ok(
  script.indexOf("assertSourceObjectReadMatches(result, uploadSource, listed.Key)") <
  script.indexOf("new PutObjectCommand({\n        Bucket: destinationBucket"),
  "source identity must be checked before writing the content-addressed blob",
);
assert.equal(
  (packageJson.scripts.test.match(/node scripts\/test-storage-backup-source-read-consistency\.mjs/g) || []).length,
  1,
  "source read-consistency regression must be registered exactly once in npm test",
);

console.log("Storage backup source read-consistency runtime regression: PASS");
