import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { assertRestoreTargetEmpty } from "./storage-restore-target-empty.mjs";
import {
  listRestoreTargetObjects,
  inspectExistingRestoreTarget,
  restoreMissingObjects,
  assertRestoreTargetComplete,
  readBodyDigest,
} from "./storage-restore-target-inventory.mjs";

class ListObjectsV2Command {
  constructor(input) { this.input = input; }
}
class GetObjectCommand {
  constructor(input) { this.input = input; }
}
class PutObjectCommand {
  constructor(input) { this.input = input; }
}

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Target verification must consume the SDK stream incrementally, not call
// transformToByteArray() and materialize a potentially multi-gigabyte object.
const streamChunk = Buffer.alloc(64 * 1024, 0x5a);
const expectedStreamHash = createHash("sha256");
for (let index = 0; index < 32; index += 1) expectedStreamHash.update(streamChunk);
let streamedChunks = 0;
let byteArrayMaterializations = 0;
const streamingBody = {
  async *[Symbol.asyncIterator]() {
    for (let index = 0; index < 32; index += 1) {
      streamedChunks += 1;
      yield streamChunk;
    }
  },
  async transformToByteArray() {
    byteArrayMaterializations += 1;
    throw new Error("target verification must not materialize the full object");
  },
};
const streamingDigest = await readBodyDigest(streamingBody);
assert.deepEqual(streamingDigest, {
  size: 32 * streamChunk.length,
  sha256: expectedStreamHash.digest("hex"),
});
assert.equal(streamedChunks, 32);
assert.equal(byteArrayMaterializations, 0);

function createTargetClient({
  initial = [],
  pageSize = 1000,
  failPutAt = null,
  corruptPutKey = null,
  corruptPutMetadataKey = null,
} = {}) {
  const objects = new Map(initial.map(([key, bytes]) => [key, Buffer.from(bytes)]));
  const objectMetadata = new Map(initial.map(([key, bytes, metadata = {}]) => [key, { ...metadata }]));
  const putKeys = [];
  const listInputs = [];
  let putCount = 0;

  return {
    objects,
    objectMetadata,
    putKeys,
    listInputs,
    async send(command) {
      const input = command.input;
      if (command instanceof ListObjectsV2Command) {
        listInputs.push(input);
        const keys = [...objects.keys()].sort();
        const start = input.ContinuationToken === undefined ? 0 : Number(input.ContinuationToken);
        const limit = Math.min(input.MaxKeys || pageSize, pageSize);
        const pageKeys = keys.slice(start, start + limit);
        const truncated = start + limit < keys.length;
        return {
          IsTruncated: truncated,
          KeyCount: pageKeys.length,
          Contents: pageKeys.map((Key) => ({ Key })),
          ...(truncated ? { NextContinuationToken: String(start + limit) } : {}),
        };
      }
      if (command instanceof GetObjectCommand) {
        if (!objects.has(input.Key)) throw new Error("NoSuchKey: " + input.Key);
        const bytes = Buffer.from(objects.get(input.Key));
        return {
          ...(objectMetadata.get(input.Key) || {}),
          Body: Readable.from([bytes]),
        };
      }
      if (command instanceof PutObjectCommand) {
        putCount += 1;
        if (failPutAt !== null && putCount === failPutAt) {
          throw new Error("simulated connection loss during target write");
        }
        putKeys.push(input.Key);
        let bytes = Buffer.from(input.Body);
        if (corruptPutKey === input.Key) {
          bytes = Buffer.from(bytes);
          if (bytes.length) bytes[0] ^= 0xff;
        }
        objects.set(input.Key, bytes);
        const storedMetadata = {
          ContentType: input.ContentType,
          ...(input.CacheControl ? { CacheControl: input.CacheControl } : {}),
          ...(input.ContentDisposition ? { ContentDisposition: input.ContentDisposition } : {}),
          ...(input.ContentEncoding ? { ContentEncoding: input.ContentEncoding } : {}),
          ...(input.ContentLanguage ? { ContentLanguage: input.ContentLanguage } : {}),
          ...(input.Expires ? { Expires: input.Expires } : {}),
          Metadata: Object.fromEntries(
            Object.entries(input.Metadata || {}).map(([key, value]) => [key.toLowerCase(), value]),
          ),
        };
        if (corruptPutMetadataKey === input.Key) storedMetadata.ContentType = "application/pdf";
        objectMetadata.set(input.Key, storedMetadata);
        return {};
      }
      throw new Error("Unexpected fake S3 command");
    },
  };
}

const payloads = [
  ["documents/a.txt", Buffer.from("alpha")],
  ["documents/b.txt", Buffer.from("bravo")],
  ["documents/c.txt", Buffer.from("charlie")],
];
const manifestObjects = payloads.map(([key, bytes]) => ({
  key,
  size: bytes.length,
  sha256: digest(bytes),
  content_type: "text/plain",
  cache_control: "public, max-age=60",
  content_disposition: "inline",
  content_language: "it",
  expires: "2026-12-31T23:59:59.000Z",
  metadata: { "x-document-kind": "test" },
}));
const verifiedObjects = payloads.map(([key, bytes], index) => ({
  item: manifestObjects[index],
  bytes,
}));

const unsafeRestoreKeys = [
  "documents/../private.pdf",
  "documents/./file.pdf",
  "documents//file.pdf",
  "documents/bad#key.pdf",
  "documents/bad%key.pdf",
  "documents/é.pdf",
];
for (const unsafeKey of unsafeRestoreKeys) {
  const invalidItem = { ...manifestObjects[0], key: unsafeKey };
  const preflightTarget = createTargetClient();
  await assert.rejects(
    () => inspectExistingRestoreTarget({
      client: preflightTarget,
      bucket: "recovery-bucket",
      ListObjectsV2Command,
      GetObjectCommand,
      manifestObjects: [invalidItem],
      readBodyDigest,
    }),
    /invalid object entry/,
    "target preflight must reject an unsafe array-mode key before listing: " + unsafeKey,
  );
  assert.equal(preflightTarget.listInputs.length, 0,
    "invalid manifest arrays must fail before target inventory requests");

  const writeTarget = createTargetClient();
  await assert.rejects(
    () => restoreMissingObjects({
      client: writeTarget,
      bucket: "recovery-bucket",
      verifiedObjects: [{ item: invalidItem, bytes: payloads[0][1] }],
      existingKeys: new Set(),
      PutObjectCommand,
      GetObjectCommand,
      readBodyDigest,
    }),
    /invalid or unsafe object key/,
    "direct array-mode restore must reject an unsafe key before writing: " + unsafeKey,
  );
  assert.equal(writeTarget.putKeys.length, 0,
    "invalid verified arrays must be rejected before the first target write");
}
console.log("PASS: restore target preflight and array-mode writes reject invalid Supabase object keys before target operations.");


const matchingTargetMetadata = {
  ContentType: "text/plain",
  CacheControl: "public, max-age=60",
  ContentDisposition: "inline",
  ContentLanguage: "it",
  Expires: new Date("2026-12-31T23:59:59.000Z"),
  Metadata: { "x-document-kind": "test" },
};

// A normal multi-page target listing must consume every continuation token.
const paginatedClient = createTargetClient({ initial: payloads, pageSize: 1 });
const paginated = await listRestoreTargetObjects(
  paginatedClient, "recovery-bucket", ListObjectsV2Command, { maxKeys: 1 },
);
assert.deepEqual(paginated.map((item) => item.Key), payloads.map(([key]) => key));
assert.deepEqual(
  paginatedClient.listInputs.map((input) => input.ContinuationToken ?? null),
  [null, "1", "2"],
);

// A truncated response without a token, a repeated token, duplicate keys,
// and inconsistent page counts must never be accepted as a complete inventory.
const malformedClients = [
  {
    name: "missing continuation token",
    async send() { return { IsTruncated: true, KeyCount: 0, Contents: [] }; },
  },
  {
    name: "repeated continuation token",
    calls: 0,
    async send() {
      this.calls += 1;
      return this.calls === 1
        ? { IsTruncated: true, KeyCount: 0, Contents: [], NextContinuationToken: "loop" }
        : { IsTruncated: true, KeyCount: 0, Contents: [], NextContinuationToken: "loop" };
    },
  },
  {
    name: "duplicate key across pages",
    calls: 0,
    async send() {
      this.calls += 1;
      return this.calls === 1
        ? { IsTruncated: true, KeyCount: 1, Contents: [{ Key: "same.txt" }], NextContinuationToken: "next" }
        : { IsTruncated: false, KeyCount: 1, Contents: [{ Key: "same.txt" }] };
    },
  },
  {
    name: "inconsistent KeyCount",
    async send() { return { IsTruncated: false, KeyCount: 2, Contents: [{ Key: "one.txt" }] }; },
  },
];
for (const malformed of malformedClients) {
  await assert.rejects(
    () => listRestoreTargetObjects(malformed, "recovery-bucket", ListObjectsV2Command, { maxKeys: 1 }),
    /continuation token|duplicate object key|inconsistent KeyCount/,
    malformed.name,
  );
}

// Reproduce the old restore failure: after the first object is written, a
// connection failure leaves a partial target that the old empty-only gate rejects.
const target = createTargetClient({ pageSize: 2, failPutAt: 2 });
const initialState = await inspectExistingRestoreTarget({
  client: target,
  bucket: "recovery-bucket",
  ListObjectsV2Command,
  GetObjectCommand,
  manifestObjects,
  readBodyDigest,
});
assert.equal(initialState.existingKeys.size, 0);
await assert.rejects(
  () => restoreMissingObjects({
    client: target,
    bucket: "recovery-bucket",
    verifiedObjects,
    existingKeys: initialState.existingKeys,
    PutObjectCommand,
    GetObjectCommand,
    readBodyDigest,
  }),
  /simulated connection loss/,
);
assert.deepEqual([...target.objects.keys()], ["documents/a.txt"]);

const oldEmptyOnlyClient = {
  async send(command) {
    const key = [...target.objects.keys()][0];
    return {
      IsTruncated: false,
      KeyCount: key ? 1 : 0,
      Contents: key ? [{ Key: key }] : [],
    };
  },
};
await assert.rejects(
  () => assertRestoreTargetEmpty(oldEmptyOnlyClient, "recovery-bucket", ListObjectsV2Command),
  /Restore target bucket is not empty/,
  "the previous empty-only gate made the partial restore non-retryable",
);

// The new preflight accepts only exact, byte-verified objects from the same
// manifest, skips them, and writes only the missing objects.
const retryState = await inspectExistingRestoreTarget({
  client: target,
  bucket: "recovery-bucket",
  ListObjectsV2Command,
  GetObjectCommand,
  manifestObjects,
  readBodyDigest,
});
assert.deepEqual([...retryState.existingKeys], ["documents/a.txt"]);

// Reproduce the resume gap: the existing bytes match, so the old byte-only
// preflight accepted this object even though its browser-visible Content-Type
// differed from the selected manifest. A resumed restore must reject it.
const wrongContentTypeTarget = createTargetClient({
  initial: [[
    "documents/a.txt",
    payloads[0][1],
    {
      ContentType: "application/pdf",
      CacheControl: "public, max-age=60",
      ContentDisposition: "inline",
      ContentLanguage: "it",
      Expires: new Date("2026-12-31T23:59:59.000Z"),
      Metadata: { "x-document-kind": "test" },
    },
  ]],
});
assert.equal(digest(wrongContentTypeTarget.objects.get("documents/a.txt")), manifestObjects[0].sha256,
  "the reproduced target has matching bytes and would pass the old byte-only check");
await assert.rejects(
  () => inspectExistingRestoreTarget({
    client: wrongContentTypeTarget,
    bucket: "recovery-bucket",
    ListObjectsV2Command,
    GetObjectCommand,
    manifestObjects,
    readBodyDigest,
  }),
  /metadata does not match the selected snapshot \(ContentType\)/,
);
assert.equal(wrongContentTypeTarget.putKeys.length, 0, "metadata mismatch must fail before any overwrite");

const wrongUserMetadataTarget = createTargetClient({
  initial: [[
    "documents/a.txt",
    payloads[0][1],
    {
      ContentType: "text/plain",
      CacheControl: "public, max-age=60",
      ContentDisposition: "inline",
      ContentLanguage: "it",
      Expires: new Date("2026-12-31T23:59:59.000Z"),
      Metadata: { "x-document-kind": "other" },
    },
  ]],
});
await assert.rejects(
  () => inspectExistingRestoreTarget({
    client: wrongUserMetadataTarget,
    bucket: "recovery-bucket",
    ListObjectsV2Command,
    GetObjectCommand,
    manifestObjects,
    readBodyDigest,
  }),
  /metadata does not match the selected snapshot \(Metadata\)/,
);

const caseInsensitiveMetadataTarget = createTargetClient({
  initial: [[
    "documents/a.txt",
    payloads[0][1],
    {
      ContentType: "text/plain",
      CacheControl: "public, max-age=60",
      ContentDisposition: "inline",
      ContentLanguage: "it",
      Expires: new Date("2026-12-31T23:59:59.000Z"),
      Metadata: { "X-Document-Kind": "test" },
    },
  ]],
});
const caseInsensitiveMetadataState = await inspectExistingRestoreTarget({
  client: caseInsensitiveMetadataTarget,
  bucket: "recovery-bucket",
  ListObjectsV2Command,
  GetObjectCommand,
  manifestObjects,
  readBodyDigest,
});
assert.deepEqual([...caseInsensitiveMetadataState.existingKeys], ["documents/a.txt"],
  "S3 user-metadata key casing must be normalized before comparison");

const retryStats = await restoreMissingObjects({
  client: target,
  bucket: "recovery-bucket",
  verifiedObjects,
  existingKeys: retryState.existingKeys,
  PutObjectCommand,
  GetObjectCommand,
  readBodyDigest,
});
assert.deepEqual(retryStats, { written: 2, resumed: 1 });
assert.deepEqual(target.putKeys, [
  "documents/a.txt",
  "documents/b.txt",
  "documents/c.txt",
]);

const completed = await assertRestoreTargetComplete({
  client: target,
  bucket: "recovery-bucket",
  ListObjectsV2Command,
  GetObjectCommand,
  readBodyDigest,
  manifestObjects,
});
assert.deepEqual(completed.map((item) => item.Key).sort(), manifestObjects.map((item) => item.key).sort());
assert.deepEqual(
  [...target.objects.entries()].map(([key, bytes]) => [key, digest(bytes)]).sort(([a], [b]) => a.localeCompare(b)),
  manifestObjects.map((item) => [item.key, item.sha256]).sort(([a], [b]) => a.localeCompare(b)),
);

// Reproduce the final-inventory gap: an existing object passes the initial
// byte/metadata preflight, then changes while the remaining objects are restored.
// A key-only completion inventory still sees the exact manifest key set and used
// to accept this partial restore as complete.
const postPreflightMutationTarget = createTargetClient({
  initial: [["documents/a.txt", payloads[0][1], { ...matchingTargetMetadata }]],
});
const postPreflightState = await inspectExistingRestoreTarget({
  client: postPreflightMutationTarget,
  bucket: "recovery-bucket",
  ListObjectsV2Command,
  GetObjectCommand,
  manifestObjects,
  readBodyDigest,
});
assert.deepEqual([...postPreflightState.existingKeys], ["documents/a.txt"]);
postPreflightMutationTarget.objects.set("documents/a.txt", Buffer.alloc(payloads[0][1].length, 0x58));
await restoreMissingObjects({
  client: postPreflightMutationTarget,
  bucket: "recovery-bucket",
  verifiedObjects,
  existingKeys: postPreflightState.existingKeys,
  PutObjectCommand,
  GetObjectCommand,
  readBodyDigest,
});
const keyOnlyInventory = await listRestoreTargetObjects(
  postPreflightMutationTarget, "recovery-bucket", ListObjectsV2Command,
);
assert.deepEqual(
  keyOnlyInventory.map((item) => item.Key).sort(),
  manifestObjects.map((item) => item.key).sort(),
  "the old key-only completion check would accept the unchanged key set",
);
await assert.rejects(
  () => assertRestoreTargetComplete({
    client: postPreflightMutationTarget,
    bucket: "recovery-bucket",
    ListObjectsV2Command,
    GetObjectCommand,
    readBodyDigest,
    manifestObjects,
  }),
  /completion verification found a content mismatch/,
  "final completion must detect bytes changed after the initial preflight",
);

// Metadata can also change after preflight while all keys and bytes remain
// unchanged. The final completion pass must re-check manifest-preserved headers.
const postPreflightMetadataTarget = createTargetClient({
  initial: [["documents/a.txt", payloads[0][1], { ...matchingTargetMetadata }]],
});
const metadataPreflightState = await inspectExistingRestoreTarget({
  client: postPreflightMetadataTarget,
  bucket: "recovery-bucket",
  ListObjectsV2Command,
  GetObjectCommand,
  manifestObjects,
  readBodyDigest,
});
postPreflightMetadataTarget.objectMetadata.set("documents/a.txt", {
  ...matchingTargetMetadata,
  ContentType: "application/pdf",
});
await restoreMissingObjects({
  client: postPreflightMetadataTarget,
  bucket: "recovery-bucket",
  verifiedObjects,
  existingKeys: metadataPreflightState.existingKeys,
  PutObjectCommand,
  GetObjectCommand,
  readBodyDigest,
});
await assert.rejects(
  () => assertRestoreTargetComplete({
    client: postPreflightMetadataTarget,
    bucket: "recovery-bucket",
    ListObjectsV2Command,
    GetObjectCommand,
    readBodyDigest,
    manifestObjects,
  }),
  /metadata does not match the selected snapshot \(ContentType\)/,
  "final completion must detect metadata changed after the initial preflight",
);

console.log("PASS: final restore inventory re-verifies SHA-256, size and preserved metadata; post-preflight byte/metadata mutations are rejected.");

// Existing folder markers, unknown keys, and same-key objects with wrong bytes
// remain hard failures; the resumable path never overwrites or deletes them.
for (const [key, bytes] of [
  ["empty-folder/", Buffer.alloc(0)],
  ["unrelated.txt", Buffer.from("unrelated")],
  ["documents/a.txt", Buffer.from("wrong")],
]) {
  const conflicting = createTargetClient({ initial: [[key, bytes]] });
  await assert.rejects(
    () => inspectExistingRestoreTarget({
      client: conflicting,
      bucket: "recovery-bucket",
      ListObjectsV2Command,
      GetObjectCommand,
      manifestObjects,
      readBodyDigest,
    }),
    /unexpected object|does not match the selected snapshot/,
  );
  assert.equal(conflicting.putKeys.length, 0);
}

// A successful PUT is not enough: a corrupt read-after-write must fail.
const corruptTarget = createTargetClient({ corruptPutKey: "documents/a.txt" });
const corruptState = await inspectExistingRestoreTarget({
  client: corruptTarget,
  bucket: "recovery-bucket",
  ListObjectsV2Command,
  GetObjectCommand,
  manifestObjects,
  readBodyDigest,
});
await assert.rejects(
  () => restoreMissingObjects({
    client: corruptTarget,
    bucket: "recovery-bucket",
    verifiedObjects,
    existingKeys: corruptState.existingKeys,
    PutObjectCommand,
    GetObjectCommand,
    readBodyDigest,
  }),
  /read-after-write SHA-256\/size verification/,
);

// Read-after-write must also verify metadata, not just bytes.
const corruptMetadataTarget = createTargetClient({ corruptPutMetadataKey: "documents/a.txt" });
const corruptMetadataState = await inspectExistingRestoreTarget({
  client: corruptMetadataTarget,
  bucket: "recovery-bucket",
  ListObjectsV2Command,
  GetObjectCommand,
  manifestObjects,
  readBodyDigest,
});
await assert.rejects(
  () => restoreMissingObjects({
    client: corruptMetadataTarget,
    bucket: "recovery-bucket",
    verifiedObjects,
    existingKeys: corruptMetadataState.existingKeys,
    PutObjectCommand,
    GetObjectCommand,
    readBodyDigest,
  }),
  /metadata does not match the selected snapshot \(ContentType\)/,
  "a successful PUT with correct bytes but wrong metadata must not be certified",
);

console.log("PASS: restore target pagination consumes all pages and fails closed on malformed/repeated tokens.");
console.log("PASS: interrupted R2 restore resumes only when existing bytes and object metadata match the manifest.");
console.log("PASS: object metadata casing, mismatches and read-after-write metadata are verified.");
console.log("PASS: folder markers, unexpected keys, mismatched bytes and corrupt read-after-write remain blocked.");
