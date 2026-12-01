import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createRestoreManifestStore } from "./storage-restore-manifest-store.mjs";
import { stageVerifiedRestoreObjects, readStagedRestoreObjects } from "./storage-restore-staging.mjs";
import {
  inspectExistingRestoreTarget,
  restoreMissingObjects,
  assertRestoreTargetComplete,
  readBodyDigest,
} from "./storage-restore-target-inventory.mjs";

class GetObjectCommand { constructor(input) { this.input = input; } }
class ListObjectsV2Command { constructor(input) { this.input = input; } }
class PutObjectCommand { constructor(input) { this.input = input; } }
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const tempRoot = await mkdtemp(join(tmpdir(), "bethag-restore-manifest-test-"));
const payloads = [
  ["documents/a.pdf", Buffer.from("alpha-pdf")],
  ["documents/b.pdf", Buffer.from("bravo-pdf")],
  ["documents/rapporto & allegati.pdf", Buffer.from("charlie-pdf")],
];
const entries = payloads.map(([key, bytes], index) => {
  const sha256 = hash(bytes);
  return { key, blob_key: "backups/objects/" + sha256 + "/snapshot-" + index,
    size: bytes.length, sha256, content_type: "application/pdf",
    metadata: { origin: "manifest-store-test" } };
});
const manifest = {
  format: "bethag-storage-backup/v1", snapshot_id: "20261130-230000000Z",
  created_at: "2026-11-30T23:00:00.000Z", source_bucket: "bethag-documents",
  object_count: entries.length, objects: entries,
};
const manifestBytes = Buffer.from(JSON.stringify(manifest));
const manifestSha = hash(manifestBytes);
let byteArrayCalls = 0;
const chunkedBody = {
  async *[Symbol.asyncIterator]() {
    for (let offset = 0; offset < manifestBytes.length; offset += 17) {
      yield manifestBytes.subarray(offset, Math.min(offset + 17, manifestBytes.length));
    }
  },
  async transformToByteArray() {
    byteArrayCalls += 1;
    throw new Error("manifest restore must not materialize the complete response body");
  },
};

let store;
let staged;
try {
  store = await createRestoreManifestStore({
    body: chunkedBody,
    metadata: { format: "bethag-storage-backup-v1", sha256: manifestSha },
    tempRoot,
  });
  assert.equal(byteArrayCalls, 0);
  assert.equal(store.objectCount, 3);
  assert.equal(store.snapshotId, manifest.snapshot_id);
  assert.equal(store.totalBytes, payloads.reduce((sum, [, bytes]) => sum + bytes.length, 0));
  assert.equal(store.getObjectByKey("documents/b.pdf").sha256, entries[1].sha256);
  assert.equal(store.getObjectByKey("empty-folder/"), null);
  assert.ok(store.maxBufferedBytes < 64 * 1024);
  const iterated = [];
  for await (const row of store.iterateObjects()) iterated.push(row.item.key);
  assert.deepEqual(iterated, entries.map((item) => item.key));

  await assert.rejects(() => createRestoreManifestStore({
    body: Readable.from([manifestBytes]), metadata: {}, tempRoot,
  }), /missing a valid SHA-256 metadata digest/);
  await assert.rejects(() => createRestoreManifestStore({
    body: Readable.from([manifestBytes]), metadata: { sha256: "A".repeat(64) }, tempRoot,
  }), /missing a valid SHA-256 metadata digest/);
  await assert.rejects(() => createRestoreManifestStore({
    body: Readable.from([manifestBytes]), metadata: { sha256: "0".repeat(64) }, tempRoot,
  }), /Manifest SHA-256 metadata mismatch/);

  const duplicate = { ...manifest, object_count: 2, objects: [entries[0], entries[0]] };
  const duplicateBytes = Buffer.from(JSON.stringify(duplicate));
  await assert.rejects(() => createRestoreManifestStore({
    body: Readable.from([duplicateBytes]), metadata: { sha256: hash(duplicateBytes) }, tempRoot,
  }), /duplicate source object keys/);


  // JSON.parse silently keeps the last value for duplicate object properties.
  // Reject ambiguous manifest entries before validation can observe only the
  // collapsed value, including exact and escaped-equivalent nested metadata keys.
  const baseEntryJson = JSON.stringify(entries[0]);
  const duplicateEntryKeyJson = baseEntryJson.replace(
    '"key":"documents/a.pdf"',
    '"key":"documents/a.pdf","key":"documents/other.pdf"',
  );
  assert.notEqual(duplicateEntryKeyJson, baseEntryJson);
  const duplicateEntryKeyBytes = Buffer.from(
    '{"format":"bethag-storage-backup/v1","snapshot_id":"duplicate-entry-key","object_count":1,"objects":[' +
    duplicateEntryKeyJson + ']}',
  );
  await assert.rejects(() => createRestoreManifestStore({
    body: Readable.from([duplicateEntryKeyBytes]),
    metadata: { sha256: hash(duplicateEntryKeyBytes) },
    tempRoot,
  }), /duplicate JSON object property/);

  const duplicateMetadataJson = baseEntryJson.replace(
    '"origin":"manifest-store-test"',
    '"origin":"first","origin":"second"',
  );
  assert.notEqual(duplicateMetadataJson, baseEntryJson);
  const duplicateMetadataBytes = Buffer.from(
    '{"format":"bethag-storage-backup/v1","snapshot_id":"duplicate-metadata-key","object_count":1,"objects":[' +
    duplicateMetadataJson + ']}',
  );
  await assert.rejects(() => createRestoreManifestStore({
    body: Readable.from([duplicateMetadataBytes]),
    metadata: { sha256: hash(duplicateMetadataBytes) },
    tempRoot,
  }), /duplicate JSON object property/);

  const escapedDuplicateMetadataJson = baseEntryJson.replace(
    '"origin":"manifest-store-test"',
    '"origin":"first","\\u006frigin":"second"',
  );
  assert.notEqual(escapedDuplicateMetadataJson, baseEntryJson);
  const escapedDuplicateMetadataBytes = Buffer.from(
    '{"format":"bethag-storage-backup/v1","snapshot_id":"escaped-duplicate-metadata-key","object_count":1,"objects":[' +
    escapedDuplicateMetadataJson + ']}',
  );
  await assert.rejects(() => createRestoreManifestStore({
    body: Readable.from([escapedDuplicateMetadataBytes]),
    metadata: { sha256: hash(escapedDuplicateMetadataBytes) },
    tempRoot,
  }), /duplicate JSON object property/);
  console.log("PASS runtime: duplicate JSON object properties, including escaped-equivalent nested metadata keys, are rejected before restore staging.");

  // The delimiter-isolation pass must enforce the same depth ceiling before
  // it allocates a stack proportional to an attacker-controlled nested value.
  const excessiveNestingDepth = 100_000;
  const excessiveNestedValue = "[".repeat(excessiveNestingDepth) + "0" + "]".repeat(excessiveNestingDepth);
  const excessiveNestingEntryJson = baseEntryJson.slice(0, -1) + ',"extension":' + excessiveNestedValue + "}";
  const excessiveNestingBytes = Buffer.from(
    '{"format":"bethag-storage-backup/v1","snapshot_id":"excessive-nesting","object_count":1,"objects":[' +
    excessiveNestingEntryJson + "]}",
  );
  assert.ok(excessiveNestingBytes.byteLength < 1024 * 1024,
    "the deep-nesting regression must stay within the existing per-entry byte limit");
  await assert.rejects(() => createRestoreManifestStore({
    body: Readable.from([excessiveNestingBytes]),
    metadata: { sha256: hash(excessiveNestingBytes) },
    tempRoot,
  }), /maximum JSON nesting depth during streaming scan/);
  console.log("PASS runtime: deeply nested manifest values are rejected by the delimiter scan at the configured depth before unbounded stack growth.");

  const folderMarker = { ...manifest, object_count: 1, objects: [{ ...entries[0], key: "empty-folder/" }] };
  const folderBytes = Buffer.from(JSON.stringify(folderMarker));
  await assert.rejects(() => createRestoreManifestStore({
    body: Readable.from([folderBytes]), metadata: { sha256: hash(folderBytes) }, tempRoot,
  }), /invalid or unsafe object entry/);

  // Supabase Storage's S3 PutObject path calls mustBeValidKey(Key) before upload.
  // Unsupported keys must fail during manifest parsing, before source staging.
  const invalidObjectKeys = [
    "documents/bad#key.pdf",
    "documents/bad%key.pdf",
    "documents/è.pdf",
  ];
  let invalidKeySourceReads = 0;
  let invalidKeyTargetCommittedWrites = 0;
  const invalidKeyTargetObjects = new Map();
  const invalidKeySourceClient = {
    async send(command) {
      invalidKeySourceReads += 1;
      const index = entries.findIndex((item) => item.blob_key === command.input.Key);
      assert.notEqual(index, -1);
      return { Body: Readable.from([payloads[index][1]]) };
    },
  };
  const invalidKeyTargetClient = {
    async send(command) {
      if (command instanceof ListObjectsV2Command) {
        const keys = [...invalidKeyTargetObjects.keys()];
        return { IsTruncated: false, KeyCount: keys.length, Contents: keys.map((Key) => ({ Key })) };
      }
      if (command instanceof PutObjectCommand) {
        if (invalidObjectKeys.includes(command.input.Key)) {
          throw new Error("Supabase Storage rejected an invalid object key");
        }
        const chunks = [];
        for await (const chunk of command.input.Body) chunks.push(Buffer.from(chunk));
        invalidKeyTargetObjects.set(command.input.Key, Buffer.concat(chunks));
        invalidKeyTargetCommittedWrites += 1;
        return {};
      }
      if (command instanceof GetObjectCommand) {
        const bytes = invalidKeyTargetObjects.get(command.input.Key);
        if (!bytes) throw new Error("NoSuchKey");
        return {
          ContentType: "application/pdf",
          Metadata: { origin: "manifest-store-test" },
          Body: Readable.from([bytes]),
        };
      }
      throw new Error("Unexpected invalid-key target command");
    },
  };
  for (const invalidKey of invalidObjectKeys) {
    const invalidKeyManifest = {
      ...manifest,
      object_count: 2,
      objects: [entries[0], { ...entries[1], key: invalidKey }],
    };
    const invalidKeyBytes = Buffer.from(JSON.stringify(invalidKeyManifest));
    let invalidKeyStore;
    let invalidKeyStaged;
    try {
      await assert.rejects(async () => {
        invalidKeyStore = await createRestoreManifestStore({
          body: Readable.from([invalidKeyBytes]),
          metadata: { sha256: hash(invalidKeyBytes) },
          tempRoot,
        });
        invalidKeyStaged = await stageVerifiedRestoreObjects({
          client: invalidKeySourceClient, bucket: "r2-backups", GetObjectCommand,
          manifestStore: invalidKeyStore, tempRoot,
        });
        const invalidKeyPreflight = await inspectExistingRestoreTarget({
          client: invalidKeyTargetClient, bucket: "recovery-bucket",
          ListObjectsV2Command, GetObjectCommand,
          manifestStore: invalidKeyStore, readBodyDigest,
        });
        await restoreMissingObjects({
          client: invalidKeyTargetClient, bucket: "recovery-bucket",
          verifiedObjects: readStagedRestoreObjects(invalidKeyStore),
          existingKeys: invalidKeyPreflight.existingKeys,
          PutObjectCommand, GetObjectCommand, readBodyDigest,
        });
      }, /invalid or unsafe object entry/);
      assert.equal(invalidKeySourceReads, 0,
        "Supabase-invalid manifest keys must be rejected before any source blob read");
      assert.equal(invalidKeyTargetCommittedWrites, 0,
        "Supabase-invalid manifest keys must be rejected before any recovery target write");
    } finally {
      try { await invalidKeyStaged?.cleanup(); }
      finally { await invalidKeyStore?.close(); }
    }
  }
  console.log("PASS runtime: Supabase-invalid object keys are rejected before source staging or recovery target writes.");


  const unsafeKeyCases = [
    "documents/../private.pdf",
    "documents/./file.pdf",
    "documents//file.pdf",
    "documents/subfolder/../private.pdf",
    "documents/" + String.fromCharCode(0) + "private.pdf",
    "documents/" + String.fromCharCode(10) + "private.pdf",
  ];
  for (const unsafeKey of unsafeKeyCases) {
    const unsafeManifest = {
      ...manifest,
      object_count: 1,
      objects: [{ ...entries[0], key: unsafeKey }],
    };
    const unsafeBytes = Buffer.from(JSON.stringify(unsafeManifest));
    await assert.rejects(() => createRestoreManifestStore({
      body: Readable.from([unsafeBytes]),
      metadata: { sha256: hash(unsafeBytes) },
      tempRoot,
    }), /invalid or unsafe object entry/,
      "unsafe Storage object key must fail during manifest parsing: " + JSON.stringify(unsafeKey));
  }
  console.log("PASS runtime: R2 restore manifest rejects dot segments, empty path segments and control characters.");

  const invalidFormatBytes = Buffer.from(JSON.stringify(manifest));
  await assert.rejects(() => createRestoreManifestStore({
    body: Readable.from([invalidFormatBytes]),
    metadata: { format: "wrong-format", sha256: hash(invalidFormatBytes) },
    tempRoot,
  }), /metadata format mismatch/);

  const oversizedEntry = {
    ...manifest,
    objects: [{ ...entries[0], metadata: { note: "x".repeat(128) } }],
    object_count: 1,
  };
  const oversizedEntryBytes = Buffer.from(JSON.stringify(oversizedEntry));
  await assert.rejects(() => createRestoreManifestStore({
    body: Readable.from([oversizedEntryBytes]),
    metadata: { sha256: hash(oversizedEntryBytes) },
    tempRoot,
    maxEntryBytes: 64,
  }), /object entry exceeds the configured streaming limit/);

  const malformedJsonBytes = Buffer.from(JSON.stringify(manifest).replace(/\]\}$/, ",]}"));
  await assert.rejects(() => createRestoreManifestStore({
    body: Readable.from([malformedJsonBytes]),
    metadata: { sha256: hash(malformedJsonBytes) },
    tempRoot,
  }), /invalid separator|incomplete|structurally invalid|object entries must be JSON objects/);

  const badCount = { ...manifest, object_count: 99 };
  const badCountBytes = Buffer.from(JSON.stringify(badCount));
  await assert.rejects(() => createRestoreManifestStore({
    body: Readable.from([badCountBytes]), metadata: { sha256: hash(badCountBytes) }, tempRoot,
  }), /object_count does not match/);

  await assert.rejects(() => createRestoreManifestStore({
    body: Readable.from([manifestBytes]), metadata: { sha256: manifestSha }, tempRoot,
    maxManifestBytes: 16,
  }), /exceeds the configured streaming size limit/);

  const manyEntries = Array.from({ length: 5000 }, (_, index) => {
    const bytes = Buffer.from("payload-" + index);
    const sha256 = hash(bytes);
    return { key: "documents/bulk-" + String(index).padStart(5, "0") + ".bin",
      blob_key: "backups/objects/" + sha256 + "/bulk-" + index,
      size: bytes.length, sha256 };
  });
  const largeManifest = {
    format: "bethag-storage-backup/v1", snapshot_id: "bulk-snapshot",
    object_count: manyEntries.length, objects: manyEntries,
  };
  const largeBytes = Buffer.from(JSON.stringify(largeManifest));
  const largeStore = await createRestoreManifestStore({
    body: Readable.from([largeBytes]),
    metadata: { sha256: hash(largeBytes) }, tempRoot,
  });
  try {
    assert.equal(largeStore.objectCount, 5000);
    assert.ok(largeStore.maxBufferedBytes < 64 * 1024);
    let count = 0;
    for await (const row of largeStore.iterateObjects()) count += 1;
    assert.equal(count, 5000);
    assert.equal(largeStore.getObjectByKey("documents/bulk-04999.bin").size, Buffer.byteLength("payload-4999"));
  } finally { await largeStore.close(); }

  const invalidMetadataEntry = { ...entries[0], metadata: { "bad key": "value" } };
  const invalidMetadataManifest = {
    ...manifest,
    object_count: 1,
    objects: [invalidMetadataEntry],
  };
  const invalidMetadataBytes = Buffer.from(JSON.stringify(invalidMetadataManifest));
  let invalidManifestStore;
  let invalidStaged;
  let invalidSourceReads = 0;
  let invalidTargetWrites = 0;
  let invalidTargetBytes;
  const invalidSourceClient = {
    async send(command) {
      invalidSourceReads += 1;
      assert.equal(command.input.Key, invalidMetadataEntry.blob_key);
      return { Body: Readable.from([payloads[0][1]]) };
    },
  };
  const invalidTargetClient = {
    async send(command) {
      if (command instanceof ListObjectsV2Command) {
        return { IsTruncated: false, KeyCount: 0, Contents: [] };
      }
      if (command instanceof PutObjectCommand) {
        invalidTargetWrites += 1;
        const chunks = [];
        for await (const chunk of command.input.Body) chunks.push(Buffer.from(chunk));
        invalidTargetBytes = Buffer.concat(chunks);
        return {};
      }
      if (command instanceof GetObjectCommand) {
        return {
          ContentType: "application/pdf",
          Metadata: { origin: 42 },
          Body: Readable.from([invalidTargetBytes]),
        };
      }
      throw new Error("Unexpected invalid-metadata target command");
    },
  };
  try {
    await assert.rejects(async () => {
      invalidManifestStore = await createRestoreManifestStore({
        body: Readable.from([invalidMetadataBytes]),
        metadata: { sha256: hash(invalidMetadataBytes) },
        tempRoot,
      });
      invalidStaged = await stageVerifiedRestoreObjects({
        client: invalidSourceClient, bucket: "r2-backups", GetObjectCommand,
        manifestStore: invalidManifestStore, tempRoot,
      });
      const invalidPreflight = await inspectExistingRestoreTarget({
        client: invalidTargetClient, bucket: "recovery-bucket",
        ListObjectsV2Command, GetObjectCommand,
        manifestStore: invalidManifestStore, readBodyDigest,
      });
      await restoreMissingObjects({
        client: invalidTargetClient, bucket: "recovery-bucket",
        verifiedObjects: readStagedRestoreObjects(invalidManifestStore),
        existingKeys: invalidPreflight.existingKeys,
        PutObjectCommand, GetObjectCommand, readBodyDigest,
      });
    }, /invalid user metadata HTTP header/);
    assert.equal(invalidSourceReads, 0, "invalid manifest metadata must fail before source blob staging");
    assert.equal(invalidTargetWrites, 0, "invalid manifest metadata must fail before any recovery target write");
  } finally {
    try { await invalidStaged?.cleanup(); }
    finally { await invalidManifestStore?.close(); }
  }

  const invalidMetadataCases = [
    {
      entry: { ...entries[0], metadata: { origin: 42 } },
      error: /invalid user metadata entry/,
    },
    {
      entry: { ...entries[0], metadata: { Origin: "first", origin: "second" } },
      error: /duplicate case-insensitive user metadata keys/,
    },
    {
      entry: { ...entries[0], content_type: 42 },
      error: /content_type must be a string or null/,
    },
    {
      entry: { ...entries[0], cache_control: [] },
      error: /cache_control must be a string or null/,
    },
    {
      entry: { ...entries[0], expires: 1735689600000 },
      error: /expires must be a canonical ISO-8601 UTC timestamp or null/,
    },
    {
      entry: { ...entries[0], expires: "not-a-date" },
      error: /expires must be a canonical ISO-8601 UTC timestamp or null/,
    },
    {
      entry: { ...entries[0], expires: "2026-02-31T00:00:00.000Z" },
      error: /expires must be a canonical ISO-8601 UTC timestamp or null/,
    },
    {
      entry: { ...entries[0], expires: "" },
      error: /expires must be a canonical ISO-8601 UTC timestamp or null/,
    },
    {
      entry: { ...entries[0], metadata: { "bad:key": "value" } },
      error: /invalid user metadata HTTP header/,
    },
    {
      entry: { ...entries[0], metadata: { origin: "line1\r\nx-injected: yes" } },
      error: /invalid user metadata HTTP header/,
    },
    {
      entry: { ...entries[0], metadata: { origin: "bad\u0000value" } },
      error: /invalid user metadata HTTP header/,
    },
    ...[
      ["content_type"],
      ["cache_control"],
      ["content_disposition"],
      ["content_encoding"],
      ["content_language"],
    ].map(([field]) => ({
      entry: { ...entries[0], [field]: "safe\r\nx-injected: yes" },
      error: new RegExp("Manifest field " + field + " contains an invalid HTTP header value"),
    })),
  ];
  for (const invalidCase of invalidMetadataCases) {
    const invalidCaseManifest = { ...manifest, object_count: 1, objects: [invalidCase.entry] };
    const invalidCaseBytes = Buffer.from(JSON.stringify(invalidCaseManifest));
    await assert.rejects(() => createRestoreManifestStore({
      body: Readable.from([invalidCaseBytes]),
      metadata: { sha256: hash(invalidCaseBytes) },
      tempRoot,
    }), invalidCase.error);
  }

  const sourceClient = {
    async send(command) {
      const index = entries.findIndex((item) => item.blob_key === command.input.Key);
      assert.notEqual(index, -1);
      return { Body: Readable.from([payloads[index][1]]) };
    },
  };
  staged = await stageVerifiedRestoreObjects({
    client: sourceClient, bucket: "r2-backups", GetObjectCommand, manifestStore: store, tempRoot,
  });
  assert.equal(staged.objectCount, 3);

  const targetObjects = new Map([[entries[0].key, payloads[0][1]]]);
  const targetMetadata = new Map([[entries[0].key, {
    ContentType: entries[0].content_type,
    Metadata: entries[0].metadata,
  }]]);
  const targetClient = {
    async send(command) {
      if (command instanceof ListObjectsV2Command) {
        const keys = [...targetObjects.keys()].reverse();
        return { IsTruncated: false, KeyCount: keys.length, Contents: keys.map((Key) => ({ Key })) };
      }
      if (command instanceof GetObjectCommand) {
        const bytes = targetObjects.get(command.input.Key);
        if (!bytes) throw new Error("NoSuchKey");
        return { ...(targetMetadata.get(command.input.Key) || {}), Body: Readable.from([bytes]) };
      }
      if (command instanceof PutObjectCommand) {
        const chunks = [];
        for await (const chunk of command.input.Body) chunks.push(Buffer.from(chunk));
        targetObjects.set(command.input.Key, Buffer.concat(chunks));
        targetMetadata.set(command.input.Key, {
          ContentType: command.input.ContentType, Metadata: command.input.Metadata || {},
        });
        return {};
      }
      throw new Error("Unexpected target command");
    },
  };

  const duplicateTargetClient = {
    async send(command) {
      if (command instanceof ListObjectsV2Command) {
        return { IsTruncated: false, KeyCount: 2, Contents: [{ Key: entries[0].key }, { Key: entries[0].key }] };
      }
      if (command instanceof GetObjectCommand) {
        return { ContentType: entries[0].content_type, Metadata: entries[0].metadata, Body: Readable.from([payloads[0][1]]) };
      }
      throw new Error("Unexpected duplicate-target command");
    },
  };
  await assert.rejects(
    () => inspectExistingRestoreTarget({
      client: duplicateTargetClient, bucket: "recovery-bucket", ListObjectsV2Command,
      GetObjectCommand, manifestStore: store, readBodyDigest,
    }),
    /disk index count changed during preflight/,
  );

  const preflight = await inspectExistingRestoreTarget({
    client: targetClient, bucket: "recovery-bucket", ListObjectsV2Command,
    GetObjectCommand, manifestStore: store, readBodyDigest,
  });
  assert.equal(preflight.existingCount, 1);
  assert.equal(store.existingTargetCount, 1);

  const restoreStats = await restoreMissingObjects({
    client: targetClient, bucket: "recovery-bucket",
    verifiedObjects: readStagedRestoreObjects(store), existingKeys: store,
    PutObjectCommand, GetObjectCommand, readBodyDigest,
  });
  assert.deepEqual(restoreStats, { written: 2, resumed: 1 });

  const completed = await assertRestoreTargetComplete({
    client: targetClient, bucket: "recovery-bucket", ListObjectsV2Command,
    GetObjectCommand, readBodyDigest, manifestStore: store,
  });
  assert.equal(completed.objectCount, 3);
  assert.deepEqual([...targetObjects.keys()].sort(), entries.map((item) => item.key).sort());

  console.log("PASS runtime: chunked multi-entry R2 manifest is SHA-256 verified and indexed on disk without transformToByteArray.");
  console.log("PASS runtime: manifest SHA metadata, object count, duplicate keys, folder markers and blob-key/hash relationships fail closed.");
  console.log("PASS runtime: manifest entries, staged paths and existing target keys are disk-backed and iterated one at a time.");
  console.log("PASS runtime: source staging, target preflight, restore writes and final inventory work through the disk-backed manifest store.");
} finally {
  try { await staged?.cleanup(); }
  finally { await store?.close(); }
  assert.deepEqual(await readdir(tempRoot), [], "manifest database and staged-file directories must be removed after cleanup");
  await rm(tempRoot, { recursive: true, force: true });
}
