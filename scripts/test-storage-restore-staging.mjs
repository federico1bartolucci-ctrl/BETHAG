import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import {
  readStagedRestoreObjects,
  stageVerifiedRestoreObjects,
} from "./storage-restore-staging.mjs";
import { readBodyDigest } from "./storage-restore-target-inventory.mjs";
import { restoreMissingObjects } from "./storage-restore-target-inventory.mjs";

class SourceGetObjectCommand {
  constructor(input) { this.input = input; }
}
class TargetPutObjectCommand {
  constructor(input) { this.input = input; }
}
class TargetGetObjectCommand {
  constructor(input) { this.input = input; }
}

const tempRoot = await mkdtemp(join(tmpdir(), "bethag-r2-staging-test-"));
try {
  const payloads = [
    ["documents/a.bin", Buffer.alloc(1024 * 1024, 0x41)],
    ["documents/b.bin", Buffer.alloc(1024 * 1024, 0x42)],
    ["documents/c.bin", Buffer.alloc(1024 * 1024, 0x43)],
  ];
  const manifestObjects = payloads.map(([key, bytes], index) => ({
    key,
    blob_key: "backups/objects/" + createHash("sha256").update(bytes).digest("hex") + "/snapshot-" + index,
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    content_type: "application/octet-stream",
  }));
  const sourceEvents = [];
  const sourceClient = {
    async send(command) {
      const blobKey = command.input.Key;
      const index = manifestObjects.findIndex((item) => item.blob_key === blobKey);
      assert.notEqual(index, -1);
      sourceEvents.push("source-get:" + manifestObjects[index].key);
      return { Body: Readable.from([payloads[index][1]]) };
    },
  };

  const staged = await stageVerifiedRestoreObjects({
    client: sourceClient,
    bucket: "r2-backups",
    GetObjectCommand: SourceGetObjectCommand,
    manifestObjects,
    tempRoot,
  });
  try {
    assert.deepEqual(sourceEvents, manifestObjects.map((item) => "source-get:" + item.key),
      "every source blob must be streamed and verified before any target write");
    assert.equal(staged.stagedObjects.length, manifestObjects.length);
    assert.equal(staged.totalBytes, payloads.reduce((sum, [, bytes]) => sum + bytes.length, 0));
    for (const item of staged.stagedObjects) {
      assert.equal(Object.hasOwn(item, "bytes"), false,
        "staging descriptors must retain paths, not in-memory object buffers");
      assert.equal((await stat(item.path)).size, item.item.size);
    }

    const targetEvents = [];
    const targetObjects = new Map();
    const targetClient = {
      async send(command) {
        if (command instanceof TargetPutObjectCommand) {
          const key = command.input.Key;
          targetEvents.push("put:" + key);
          const chunks = [];
          for await (const chunk of command.input.Body) chunks.push(Buffer.from(chunk));
          targetObjects.set(key, Buffer.concat(chunks));
          return {};
        }
        if (command instanceof TargetGetObjectCommand) {
          const key = command.input.Key;
          targetEvents.push("verify:" + key);
          const bytes = targetObjects.get(key);
          return { ContentType: "application/octet-stream", Body: Readable.from([Buffer.from(bytes)]) };
        }
        throw new Error("Unexpected target command");
      },
    };

    const restored = await restoreMissingObjects({
      client: targetClient,
      bucket: "recovery-bucket",
      verifiedObjects: readStagedRestoreObjects(staged.stagedObjects),
      existingKeys: new Set(),
      PutObjectCommand: TargetPutObjectCommand,
      GetObjectCommand: TargetGetObjectCommand,
      readBodyDigest,
    });
    assert.deepEqual(restored, { written: 3, resumed: 0 });
    assert.deepEqual(targetEvents, payloads.flatMap(([key]) => ["put:" + key, "verify:" + key]),
      "only one staged file may be opened and uploaded at a time");
    for (const [key, expected] of payloads) {
      assert.deepEqual(targetObjects.get(key), expected);
    }
  } finally {
    await staged.cleanup();
    await staged.cleanup();
  }

  // A corrupt later source blob must fail during staging, before the caller can
  // begin target writes. No verified payload array is retained in memory.
  const corruptSource = {
    async send(command) {
      const index = manifestObjects.findIndex((item) => item.blob_key === command.input.Key);
      const bytes = index === 1 ? Buffer.from("corrupt") : payloads[index][1];
      return { Body: Readable.from([bytes]) };
    },
  };
  await assert.rejects(
    () => stageVerifiedRestoreObjects({
      client: corruptSource,
      bucket: "r2-backups",
      GetObjectCommand: SourceGetObjectCommand,
      manifestObjects,
      tempRoot,
    }),
    /Blob integrity verification failed/,
  );
  assert.deepEqual(await readdir(tempRoot), [],
    "failed staging must remove all temporary payload files");
  await assert.rejects(
    () => readFile(join(tempRoot, "missing-marker")),
    { code: "ENOENT" },
  );

  // A source blob that exceeds its manifest-declared size must be stopped
  // before the oversized chunk is written to the private staging file.
  const expectedTinyPayload = Buffer.from("12345678");
  const expectedTinyDigest = createHash("sha256").update(expectedTinyPayload).digest("hex");
  const oversizedManifestObjects = [{
    key: "documents/oversized.bin",
    blob_key: "backups/objects/" + expectedTinyDigest + "/oversized",
    size: expectedTinyPayload.length,
    sha256: expectedTinyDigest,
  }];
  let oversizedBytesObservedDuringCleanup = null;
  let oversizedCleanupCalls = 0;
  const oversizedSource = {
    async send() {
      return {
        Body: Readable.from([
          expectedTinyPayload,
          Buffer.alloc(1024 * 1024, 0x58),
        ]),
      };
    },
  };
  await assert.rejects(
    () => stageVerifiedRestoreObjects({
      client: oversizedSource,
      bucket: "r2-backups",
      GetObjectCommand: SourceGetObjectCommand,
      manifestObjects: oversizedManifestObjects,
      tempRoot,
      removeDirectory: async (directory, options) => {
        oversizedCleanupCalls += 1;
        const files = await readdir(directory);
        assert.equal(files.length, 1);
        oversizedBytesObservedDuringCleanup = (await stat(join(directory, files[0]))).size;
        await rm(directory, options);
      },
    }),
    /exceeds its manifest-declared size/,
  );
  assert.ok(Number.isSafeInteger(oversizedBytesObservedDuringCleanup) &&
    oversizedBytesObservedDuringCleanup <= expectedTinyPayload.length,
    "the oversized source chunk must not make the staging file exceed its manifest-declared size");
  assert.equal(oversizedCleanupCalls, 1);
  assert.deepEqual(await readdir(tempRoot), [],
    "oversized source rejection must remove the private staging directory");

  let oversizedBodyConsumed = false;
  const mismatchedContentLengthSource = {
    async send() {
      return {
        ContentLength: expectedTinyPayload.length + 1,
        Body: Readable.from((async function* () {
          oversizedBodyConsumed = true;
          yield expectedTinyPayload;
        })()),
      };
    },
  };
  await assert.rejects(
    () => stageVerifiedRestoreObjects({
      client: mismatchedContentLengthSource,
      bucket: "r2-backups",
      GetObjectCommand: SourceGetObjectCommand,
      manifestObjects: oversizedManifestObjects,
      tempRoot,
    }),
    /ContentLength does not match the manifest/,
  );
  assert.equal(oversizedBodyConsumed, false,
    "a mismatched source ContentLength must fail before consuming the response body");
  assert.deepEqual(await readdir(tempRoot), []);

  // Transient filesystem cleanup failures are retried. The cleanup handle
  // remains idempotent after a successful removal.
  let transientAttempts = 0;
  const retryingRemove = async (directory, options) => {
    transientAttempts += 1;
    if (transientAttempts < 3) {
      const error = new Error("simulated transient cleanup EBUSY");
      error.code = "EBUSY";
      throw error;
    }
    await rm(directory, options);
  };
  const stagedForRetry = await stageVerifiedRestoreObjects({
    client: sourceClient,
    bucket: "r2-backups",
    GetObjectCommand: SourceGetObjectCommand,
    manifestObjects,
    tempRoot,
    removeDirectory: retryingRemove,
  });
  await stagedForRetry.cleanup();
  await stagedForRetry.cleanup();
  assert.equal(transientAttempts, 3,
    "cleanup must retry transient filesystem failures and become idempotent after success");
  assert.deepEqual(await readdir(tempRoot), []);

  // If staging fails and cleanup also fails, both failures must be surfaced;
  // silently swallowing the cleanup error could leave private documents in /tmp.
  let failedStagingDirectory;
  await assert.rejects(
    () => stageVerifiedRestoreObjects({
      client: corruptSource,
      bucket: "r2-backups",
      GetObjectCommand: SourceGetObjectCommand,
      manifestObjects,
      tempRoot,
      removeDirectory: async (directory) => {
        failedStagingDirectory = directory;
        throw new Error("simulated persistent cleanup permission failure");
      },
    }),
    (error) => {
      assert.ok(error instanceof AggregateError);
      assert.match(error.message, /sensitive staged files may remain/);
      assert.match(error.errors[0].message, /Blob integrity verification failed/);
      assert.match(error.errors[1].message, /simulated persistent cleanup permission failure/);
      assert.equal(error.stagingDirectory, failedStagingDirectory);
      return true;
    },
  );
  assert.ok((await readdir(failedStagingDirectory)).length > 0,
    "the regression must prove that the injected cleanup failure leaves staged data for operator recovery");
  await rm(failedStagingDirectory, { recursive: true, force: true });
  assert.deepEqual(await readdir(tempRoot), []);

  // A failed success-path cleanup remains retryable by its caller; the
  // cleaned flag is set only after the directory has actually been removed.
  let allowCleanup = false;
  let retryableCleanupAttempts = 0;
  let retryableDirectory;
  const retryableStage = await stageVerifiedRestoreObjects({
    client: sourceClient,
    bucket: "r2-backups",
    GetObjectCommand: SourceGetObjectCommand,
    manifestObjects,
    tempRoot,
    removeDirectory: async (directory, options) => {
      retryableDirectory = directory;
      retryableCleanupAttempts += 1;
      if (!allowCleanup) throw new Error("simulated persistent cleanup failure");
      await rm(directory, options);
    },
  });
  await assert.rejects(retryableStage.cleanup(), /simulated persistent cleanup failure/);
  assert.ok((await readdir(retryableDirectory)).length > 0);
  allowCleanup = true;
  await retryableStage.cleanup();
  assert.equal(retryableCleanupAttempts, 4,
    "a failed cleanup must not mark the staging handle as already cleaned");
  assert.deepEqual(await readdir(tempRoot), []);
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}

console.log("PASS: R2 restore stages and verifies source blobs sequentially on private disk before target writes.");
console.log("PASS: target uploads consume one staged file at a time without retaining the full snapshot in memory.");
console.log("PASS: a corrupt later source blob aborts staging and cleans temporary files before any target write.");
console.log("PASS: R2 staging cleanup retries transient filesystem errors and remains retryable after failure.");
console.log("PASS: R2 staging failures surface cleanup errors instead of silently leaving private document files.");
