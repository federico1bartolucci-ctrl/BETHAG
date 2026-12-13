import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  readBlobBodyDigest,
  readAndVerifyBlobBody,
} from "./storage-backup-blob-integrity.mjs";

const script = await readFile("scripts/backup-supabase-storage-to-r2.mjs", "utf8");
const expected = Buffer.from("BETHAG immutable backup payload");
const sha = createHash("sha256").update(expected).digest("hex");

function streamingBody(bytes, chunkSize = 7) {
  let materializationCalls = 0;
  return {
    get materializationCalls() { return materializationCalls; },
    async *[Symbol.asyncIterator]() {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        yield bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
      }
    },
    async transformToByteArray() {
      materializationCalls += 1;
      throw new Error("full-object materialization must not be used");
    },
  };
}

// Reproduce the previous failure mode: a streaming SDK body has no
// transformToByteArray requirement and must still be hashable.
const sourceBody = streamingBody(expected);
assert.equal(typeof sourceBody.transformToByteArray, "function");
assert.deepEqual(await readBlobBodyDigest(sourceBody, "source/object.pdf"), {
  size: expected.length,
  sha256: sha,
});
assert.equal(sourceBody.materializationCalls, 0);

const r2ReadBackBody = streamingBody(expected, 5);
assert.deepEqual(
  await readAndVerifyBlobBody(r2ReadBackBody, sha, expected.length, "blob"),
  { size: expected.length, sha256: sha },
);
assert.equal(r2ReadBackBody.materializationCalls, 0);

const corrupted = Buffer.from(expected);
corrupted[0] ^= 0xff;
await assert.rejects(
  () => readAndVerifyBlobBody(streamingBody(corrupted), sha, expected.length, "blob"),
  /SHA-256 mismatch/,
);
await assert.rejects(
  () => readAndVerifyBlobBody(streamingBody(Buffer.from("short")), sha, expected.length, "blob"),
  /size mismatch/,
);
await assert.rejects(
  () => readAndVerifyBlobBody(null, sha, expected.length, "blob"),
  /readable streaming body/,
);
await assert.rejects(
  () => readAndVerifyBlobBody(streamingBody(expected), "invalid", expected.length, "blob"),
  /valid SHA-256/,
);
await assert.rejects(
  () => readAndVerifyBlobBody(streamingBody(expected), sha, -1, "blob"),
  /valid byte length/,
);
await assert.rejects(
  () => readBlobBodyDigest({
    async *[Symbol.asyncIterator]() { yield "not bytes"; },
  }, "malformed"),
  /non-byte chunk/,
);
await assert.rejects(
  () => readBlobBodyDigest({
    async *[Symbol.asyncIterator]() {
      yield Buffer.from("partial");
      throw new Error("simulated source stream failure");
    },
  }, "interrupted"),
  /simulated source stream failure/,
);

assert.equal(
  script.split("readAndVerifyBlobBody(").length - 1,
  3,
  "reused blobs, new blobs and the snapshot manifest must all be streamed and read back",
);
assert.ok(script.includes("readBlobBodyDigest(result.Body, listed.Key)"),
  "source objects must be hashed incrementally");
assert.ok(script.includes("Body: uploadBody"),
  "new blobs must be uploaded from a stream, not a full-object Buffer");
assert.ok(script.includes("ContentLength: sourceDigest.size"),
  "streamed PutObject must retain the verified content length");
assert.equal(
  (script.match(/new GetObjectCommand\(\s*createConditionalSourceGetObjectInput\(/g) || []).length,
  2,
  "both source reads must be conditional and the upload read must follow the digest pass",
);
assert.doesNotMatch(
  script,
  /new GetObjectCommand\(\{\s*Bucket:\s*SOURCE_BUCKET,\s*Key:\s*listed\.Key/,
  "source reads must not use an unconditional GetObject request",
);
assert.doesNotMatch(script, /result\.Body\.transformToByteArray|stored\.Body\.transformToByteArray/,
  "source and R2 blob bodies must not be fully materialized");
console.log("PASS: Storage backup blob-integrity streaming runtime regression");
