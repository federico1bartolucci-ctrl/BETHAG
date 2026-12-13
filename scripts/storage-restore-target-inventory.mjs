import { createHash } from "node:crypto";
import { isValidSupabaseStorageObjectKey } from "./storage-restore-manifest-store.mjs";

const DEFAULT_MAX_KEYS = 1000;
const MAX_LIST_PAGES = 10000;

export async function readBodyDigest(body, { maxBytes = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new TypeError("Storage object digest maxBytes must be a non-negative safe integer");
  }
  let stream = body;
  if (typeof stream?.[Symbol.asyncIterator] !== "function" &&
      typeof stream?.transformToWebStream === "function") {
    stream = stream.transformToWebStream();
  }
  if (typeof stream?.[Symbol.asyncIterator] !== "function") {
    throw new Error("Storage object response did not contain a streaming body");
  }

  const hash = createHash("sha256");
  let size = 0;
  try {
    for await (const chunk of stream) {
      let chunkLength;
      if (Buffer.isBuffer(chunk)) chunkLength = chunk.length;
      else if (typeof chunk === "string") chunkLength = Buffer.byteLength(chunk);
      else if (ArrayBuffer.isView(chunk) || chunk instanceof ArrayBuffer) chunkLength = chunk.byteLength;
      else throw new TypeError("Storage object stream emitted a non-byte chunk");

      if (size > maxBytes - chunkLength) {
        throw new Error("Storage object stream exceeds its manifest-declared byte limit");
      }

      let bytes;
      if (Buffer.isBuffer(chunk)) bytes = chunk;
      else if (typeof chunk === "string") bytes = Buffer.from(chunk);
      else if (ArrayBuffer.isView(chunk)) {
        bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      } else bytes = Buffer.from(chunk);

      size += bytes.length;
      if (!Number.isSafeInteger(size)) {
        throw new Error("Storage object stream exceeds the safe byte-count range");
      }
      hash.update(bytes);
    }
  } catch (error) {
    stream?.destroy?.();
    throw error;
  }

  return { size, sha256: hash.digest("hex") };
}

function readExpectedRestoreObjectDigest(response, item, key) {
  if (!item || !Number.isSafeInteger(item.size) || item.size < 0) {
    throw new TypeError("Restore manifest object has an invalid expected byte size");
  }
  const contentLength = response?.ContentLength;
  if (contentLength !== undefined && contentLength !== null) {
    const declared = Number(contentLength);
    if (!Number.isSafeInteger(declared) || declared !== item.size) {
      throw new Error("Restore target ContentLength does not match the manifest for " + JSON.stringify(key));
    }
  }
  return readBodyDigest(response?.Body, { maxBytes: item.size });
}

function validateClient(client, bucket, ListObjectsV2Command) {
  if (!client || typeof client.send !== "function") {
    throw new TypeError("Restore target inventory requires an S3-compatible client");
  }
  if (typeof bucket !== "string" || bucket.trim().length === 0) {
    throw new TypeError("Restore target inventory requires a non-empty bucket name");
  }
  if (typeof ListObjectsV2Command !== "function") {
    throw new TypeError("Restore target inventory requires the ListObjectsV2 command constructor");
  }
}

function validateManifestObjects(manifestObjects) {
  if (!Array.isArray(manifestObjects)) {
    throw new TypeError("Restore target verification requires a manifest object array");
  }
  const expected = new Map();
  for (const item of manifestObjects) {
    if (!item || !isValidSupabaseStorageObjectKey(item.key) ||
        !/^[a-f0-9]{64}$/.test(item.sha256) ||
        !Number.isSafeInteger(item.size) || item.size < 0) {
      throw new Error("Restore manifest contains an invalid object entry");
    }
    if (expected.has(item.key)) {
      throw new Error("Restore manifest contains duplicate source object keys");
    }
    expected.set(item.key, item);
  }
  return expected;
}

function normalizeOptionalHeader(value, label) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") {
    throw new Error("Restore object metadata contains an invalid " + label);
  }
  return value;
}

function normalizeExpires(value, label) {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  const timestamp = date.getTime();
  if (!Number.isFinite(timestamp)) {
    throw new Error("Restore object metadata contains an invalid " + label);
  }
  return timestamp;
}

function normalizeUserMetadata(value, label) {
  if (value === null || value === undefined) return [];
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Restore object metadata contains an invalid " + label);
  }

  const entries = Object.entries(value).map(([key, entryValue]) => {
    if (!key.trim() || typeof entryValue !== "string") {
      throw new Error("Restore object metadata contains an invalid " + label + " entry");
    }
    return [key.toLowerCase(), entryValue];
  }).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);

  for (let index = 1; index < entries.length; index += 1) {
    if (entries[index - 1][0] === entries[index][0]) {
      throw new Error("Restore object metadata contains duplicate case-insensitive " + label + " keys");
    }
  }
  return entries;
}

function assertRestoreObjectMetadataMatches(item, response, key) {
  const fields = [
    ["ContentType", item.content_type || "application/octet-stream", response?.ContentType],
    ["CacheControl", item.cache_control || null, response?.CacheControl],
    ["ContentDisposition", item.content_disposition || null, response?.ContentDisposition],
    ["ContentEncoding", item.content_encoding || null, response?.ContentEncoding],
    ["ContentLanguage", item.content_language || null, response?.ContentLanguage],
  ];

  for (const [field, expectedValue, actualValue] of fields) {
    if (normalizeOptionalHeader(expectedValue, "manifest " + field) !==
        normalizeOptionalHeader(actualValue, "target " + field)) {
      throw new Error("Existing restore target object metadata does not match the selected snapshot (" +
        field + "): " + JSON.stringify(key));
    }
  }

  const expectedExpires = normalizeExpires(item.expires, "manifest Expires");
  const actualExpires = normalizeExpires(response?.Expires, "target Expires");
  if (expectedExpires !== actualExpires) {
    throw new Error("Existing restore target object metadata does not match the selected snapshot (Expires): " +
      JSON.stringify(key));
  }

  const expectedUserMetadata = normalizeUserMetadata(item.metadata, "manifest user metadata");
  const actualUserMetadata = normalizeUserMetadata(response?.Metadata, "target user metadata");
  if (JSON.stringify(expectedUserMetadata) !== JSON.stringify(actualUserMetadata)) {
    throw new Error("Existing restore target object metadata does not match the selected snapshot (Metadata): " +
      JSON.stringify(key));
  }
}

export async function listRestoreTargetObjects(
  client,
  bucket,
  ListObjectsV2Command,
  { maxKeys = DEFAULT_MAX_KEYS } = {},
) {
  validateClient(client, bucket, ListObjectsV2Command);
  if (!Number.isSafeInteger(maxKeys) || maxKeys < 1 || maxKeys > DEFAULT_MAX_KEYS) {
    throw new TypeError("Restore target inventory maxKeys must be an integer from 1 to 1000");
  }

  const objects = [];
  const seenKeys = new Set();
  const seenTokens = new Set();
  let continuationToken;
  let pageCount = 0;

  while (true) {
    pageCount += 1;
    if (pageCount > MAX_LIST_PAGES) {
      throw new Error("Restore target listing exceeded the maximum page count; refusing to assume completeness");
    }

    const input = { Bucket: bucket, MaxKeys: maxKeys };
    if (continuationToken !== undefined) input.ContinuationToken = continuationToken;
    const page = await client.send(new ListObjectsV2Command(input));

    if (!page || typeof page !== "object" || Array.isArray(page) ||
        typeof page.IsTruncated !== "boolean") {
      throw new Error("Restore target listing returned malformed pagination metadata");
    }
    if (page.Contents === undefined && page.KeyCount === undefined) {
      throw new Error("Restore target listing omitted both Contents and KeyCount");
    }

    const contents = page.Contents ?? [];
    if (!Array.isArray(contents) || contents.length > maxKeys) {
      throw new Error("Restore target listing returned malformed object contents");
    }
    if (page.KeyCount !== undefined &&
        (!Number.isSafeInteger(page.KeyCount) || page.KeyCount < 0 ||
          page.KeyCount > maxKeys || page.KeyCount !== contents.length)) {
      throw new Error("Restore target listing returned inconsistent KeyCount metadata");
    }

    for (const item of contents) {
      if (!item || typeof item !== "object" || Array.isArray(item) ||
          typeof item.Key !== "string" || item.Key.length === 0) {
        throw new Error("Restore target listing contains an object without a valid key");
      }
      if (seenKeys.has(item.Key)) {
        throw new Error("Restore target listing returned a duplicate object key");
      }
      seenKeys.add(item.Key);
      objects.push(item);
    }

    if (!page.IsTruncated) break;

    const nextToken = page.NextContinuationToken;
    if (typeof nextToken !== "string" || nextToken.trim().length === 0) {
      throw new Error("Restore target listing is truncated but omitted its continuation token");
    }
    if (seenTokens.has(nextToken)) {
      throw new Error("Restore target listing repeated a continuation token");
    }
    seenTokens.add(nextToken);
    continuationToken = nextToken;
  }

  return objects;
}

export async function* iterateRestoreTargetObjects(
  client, bucket, ListObjectsV2Command, { maxKeys = DEFAULT_MAX_KEYS } = {},
) {
  validateClient(client, bucket, ListObjectsV2Command);
  if (!Number.isSafeInteger(maxKeys) || maxKeys < 1 || maxKeys > DEFAULT_MAX_KEYS) {
    throw new TypeError("Restore target inventory maxKeys must be an integer from 1 to 1000");
  }
  const seenTokens = new Set();
  let continuationToken;
  let pageCount = 0;
  while (true) {
    pageCount += 1;
    if (pageCount > MAX_LIST_PAGES) throw new Error("Restore target listing exceeded the maximum page count; refusing to assume completeness");
    const input = { Bucket: bucket, MaxKeys: maxKeys };
    if (continuationToken !== undefined) input.ContinuationToken = continuationToken;
    const page = await client.send(new ListObjectsV2Command(input));
    if (!page || typeof page !== "object" || Array.isArray(page) || typeof page.IsTruncated !== "boolean") {
      throw new Error("Restore target listing returned malformed pagination metadata");
    }
    if (page.Contents === undefined && page.KeyCount === undefined) throw new Error("Restore target listing omitted both Contents and KeyCount");
    const contents = page.Contents ?? [];
    if (!Array.isArray(contents) || contents.length > maxKeys) throw new Error("Restore target listing returned malformed object contents");
    if (page.KeyCount !== undefined &&
        (!Number.isSafeInteger(page.KeyCount) || page.KeyCount < 0 || page.KeyCount > maxKeys || page.KeyCount !== contents.length)) {
      throw new Error("Restore target listing returned inconsistent KeyCount metadata");
    }
    for (const item of contents) {
      if (!item || typeof item !== "object" || Array.isArray(item) || typeof item.Key !== "string" || item.Key.length === 0) {
        throw new Error("Restore target listing contains an object without a valid key");
      }
      yield item;
    }
    if (!page.IsTruncated) return;
    const nextToken = page.NextContinuationToken;
    if (typeof nextToken !== "string" || nextToken.trim().length === 0) {
      throw new Error("Restore target listing is truncated but omitted its continuation token");
    }
    if (seenTokens.has(nextToken)) throw new Error("Restore target listing repeated a continuation token");
    seenTokens.add(nextToken);
    continuationToken = nextToken;
  }
}

export async function inspectExistingRestoreTarget({
  client, bucket, ListObjectsV2Command, GetObjectCommand, manifestObjects, manifestStore,
  readBodyDigest, maxKeys = DEFAULT_MAX_KEYS,
}) {
  if (typeof GetObjectCommand !== "function" || typeof readBodyDigest !== "function") {
    throw new TypeError("Restore target verification requires GetObject and body-reader functions");
  }
  const storeMode = manifestStore && typeof manifestStore.getObjectByKey === "function" &&
    typeof manifestStore.markExistingTargetKey === "function";
  const expected = storeMode ? null : validateManifestObjects(manifestObjects);
  async function verifyListedTarget(listed, item) {
    if (!item) throw new Error("Restore target contains an unexpected object; refusing to mix snapshots: " + JSON.stringify(listed.Key));
    const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: listed.Key }));
    const actual = await readExpectedRestoreObjectDigest(response, item, listed.Key);
    if (actual.size !== item.size || actual.sha256 !== item.sha256) {
      throw new Error("Existing restore target object does not match the selected snapshot: " + JSON.stringify(listed.Key));
    }
    assertRestoreObjectMetadataMatches(item, response, listed.Key);
  }
  if (storeMode) {
    manifestStore.clearExistingTargetKeys();
    let existingCount = 0;
    for await (const listed of iterateRestoreTargetObjects(client, bucket, ListObjectsV2Command, { maxKeys })) {
      await verifyListedTarget(listed, manifestStore.getObjectByKey(listed.Key));
      manifestStore.markExistingTargetKey(listed.Key);
      existingCount += 1;
    }
    if (existingCount !== manifestStore.existingTargetCount) throw new Error("Restore target disk index count changed during preflight");
    return { existingKeys: manifestStore, existingCount, targetCount: existingCount };
  }
  const targetObjects = await listRestoreTargetObjects(client, bucket, ListObjectsV2Command, { maxKeys });
  const existingKeys = new Set();
  for (const listed of targetObjects) {
    await verifyListedTarget(listed, expected.get(listed.Key));
    existingKeys.add(listed.Key);
  }
  return { existingKeys, existingCount: existingKeys.size, targetObjects };
}
export async function restoreMissingObjects({
  client, bucket, verifiedObjects, existingKeys, PutObjectCommand, GetObjectCommand, readBodyDigest,
}) {
  const storeMode = existingKeys && typeof existingKeys.hasExistingTargetKey === "function" &&
    typeof existingKeys.markExistingTargetKey === "function";
  if (!client || typeof client.send !== "function" || typeof PutObjectCommand !== "function" ||
      typeof GetObjectCommand !== "function" || typeof readBodyDigest !== "function" || !verifiedObjects ||
      (typeof verifiedObjects[Symbol.asyncIterator] !== "function" && typeof verifiedObjects[Symbol.iterator] !== "function") ||
      (!(existingKeys instanceof Set) && !storeMode)) {
    throw new TypeError("Restore resume requires a client, commands, verified objects and existing-key index");
  }
  if (Array.isArray(verifiedObjects)) {
    for (const entry of verifiedObjects) {
      if (!entry?.item || !isValidSupabaseStorageObjectKey(entry.item.key)) {
        throw new Error("Restore source contains an invalid or unsafe object key");
      }
    }
  }
  const hasExisting = (key) => storeMode ? existingKeys.hasExistingTargetKey(key) : existingKeys.has(key);
  const markExisting = (key) => storeMode ? existingKeys.markExistingTargetKey(key) : existingKeys.add(key);
  let written = 0;
  let resumed = 0;
  for await (const entry of verifiedObjects) {
    const item = entry?.item;
    const bytes = entry?.bytes;
    const body = entry?.body;
    if (!item || (bytes === undefined && (!body || (typeof body.pipe !== "function" && typeof body[Symbol.asyncIterator] !== "function")))) {
      throw new TypeError("Restore source iterator yielded an invalid verified object");
    }
    if (!isValidSupabaseStorageObjectKey(item.key)) {
      body?.destroy?.();
      throw new Error("Restore source contains an invalid or unsafe object key");
    }
    if (hasExisting(item.key)) {
      body?.destroy?.();
      resumed += 1;
      continue;
    }
    try {
      await client.send(new PutObjectCommand({
        Bucket: bucket, Key: item.key, Body: body ?? bytes, ContentLength: item.size,
        ContentType: item.content_type || "application/octet-stream",
        ...(item.cache_control ? { CacheControl: item.cache_control } : {}),
        ...(item.content_disposition ? { ContentDisposition: item.content_disposition } : {}),
        ...(item.content_encoding ? { ContentEncoding: item.content_encoding } : {}),
        ...(item.content_language ? { ContentLanguage: item.content_language } : {}),
        ...(item.expires ? { Expires: new Date(item.expires) } : {}),
        ...(item.metadata && Object.keys(item.metadata).length ? { Metadata: item.metadata } : {}),
      }));
      const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: item.key }));
      const restored = await readExpectedRestoreObjectDigest(response, item, item.key);
      if (restored.size !== item.size || restored.sha256 !== item.sha256) {
        throw new Error("Restored target object failed read-after-write SHA-256/size verification: " + JSON.stringify(item.key));
      }
      assertRestoreObjectMetadataMatches(item, response, item.key);
      written += 1;
      markExisting(item.key);
    } finally { body?.destroy?.(); }
  }
  return { written, resumed };
}
export async function assertRestoreTargetComplete({
  client, bucket, ListObjectsV2Command, GetObjectCommand, readBodyDigest,
  manifestObjects, manifestStore, maxKeys = DEFAULT_MAX_KEYS,
}) {
  if (typeof GetObjectCommand !== "function" || typeof readBodyDigest !== "function") {
    throw new TypeError("Restore completion verification requires GetObject and body-reader functions");
  }
  const storeMode = manifestStore && typeof manifestStore.getObjectByKey === "function";
  if (storeMode) {
    manifestStore.clearExistingTargetKeys();
    let targetCount = 0;
    for await (const listed of iterateRestoreTargetObjects(client, bucket, ListObjectsV2Command, { maxKeys })) {
      const item = manifestStore.getObjectByKey(listed.Key);
      if (!item) throw new Error("Restore target contains an unexpected object; refusing to mix snapshots: " + JSON.stringify(listed.Key));
      const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: listed.Key }));
      const actual = await readExpectedRestoreObjectDigest(response, item, listed.Key);
      if (actual.size !== item.size || actual.sha256 !== item.sha256) {
        throw new Error("Restore target completion verification found a content mismatch for " + JSON.stringify(listed.Key));
      }
      assertRestoreObjectMetadataMatches(item, response, listed.Key);
      manifestStore.markExistingTargetKey(listed.Key);
      targetCount += 1;
    }
    if (targetCount !== manifestStore.objectCount || manifestStore.existingTargetCount !== targetCount) {
      throw new Error("Restore target inventory does not exactly match the selected manifest");
    }
    return { objectCount: targetCount };
  }
  const expected = validateManifestObjects(manifestObjects);
  const targetObjects = await listRestoreTargetObjects(client, bucket, ListObjectsV2Command, { maxKeys });
  const targetKeys = new Set(targetObjects.map((item) => item.Key));
  if (targetKeys.size !== expected.size || [...expected.keys()].some((key) => !targetKeys.has(key))) {
    throw new Error("Restore target inventory does not exactly match the selected manifest");
  }
  for (const listed of targetObjects) {
    const item = expected.get(listed.Key);
    const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: listed.Key }));
    const actual = await readExpectedRestoreObjectDigest(response, item, listed.Key);
    if (actual.size !== item.size || actual.sha256 !== item.sha256) {
      throw new Error("Restore target completion verification found a content mismatch for " + JSON.stringify(listed.Key));
    }
    assertRestoreObjectMetadataMatches(item, response, listed.Key);
  }
  return targetObjects;
}
