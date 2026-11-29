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
          return { ContentType: "application/octet-stream", Body: { async transformToByteArray() { return Buffer.from(bytes); } } };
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
      readBodyBytes: async (body) => Buffer.from(await body.transformToByteArray()),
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
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}

console.log("PASS: R2 restore stages and verifies source blobs sequentially on private disk before target writes.");
console.log("PASS: target uploads consume one staged file at a time without retaining the full snapshot in memory.");
console.log("PASS: a corrupt later source blob aborts staging and cleans temporary files before any target write.");
