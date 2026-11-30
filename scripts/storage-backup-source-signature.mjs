import { createHash } from "node:crypto";

function normalizeLastModified(value, key) {
  if (value === null || value === undefined) {
    throw new Error("Source object listing omitted a valid LastModified timestamp for " + JSON.stringify(key));
  }
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new Error("Source object listing omitted a valid LastModified timestamp for " + JSON.stringify(key));
  }
  return date.toISOString();
}

function signatureTuple(item) {
  if (item.Size === null || item.Size === undefined) {
    throw new Error("Source object listing omitted a valid size for " + JSON.stringify(item.Key));
  }
  const size = Number(item.Size);
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new Error("Source object listing omitted a valid size for " + JSON.stringify(item.Key));
  }
  return [item.Key, size, item.ETag || null, normalizeLastModified(item.LastModified, item.Key)];
}

function updateHash(hash, tuple, first) {
  if (!first) hash.update(",");
  hash.update(JSON.stringify(tuple));
}

/**
 * Incremental equivalent of sourceObjectSignature() for an already ordered
 * ListObjectsV2 stream. It retains only the SHA-256 state and object count.
 */
export function createSourceObjectSignatureAccumulator() {
  const hash = createHash("sha256");
  hash.update("[");
  let first = true;
  let count = 0;
  let finished = false;

  return {
    update(item) {
      if (finished) throw new Error("Source signature accumulator is already finalized");
      if (typeof item?.Key !== "string" || item.Key.length === 0 || item.Key.endsWith("/")) return;
      updateHash(hash, signatureTuple(item), first);
      first = false;
      count += 1;
    },
    digest() {
      if (finished) throw new Error("Source signature accumulator is already finalized");
      hash.update("]");
      finished = true;
      return hash.digest("hex");
    },
    get count() {
      return count;
    },
  };
}

/**
 * Array compatibility helper for small deterministic tests. The production
 * backup uses the incremental accumulator to avoid retaining the inventory.
 */
export function sourceObjectSignature(items) {
  if (!Array.isArray(items)) {
    throw new TypeError("Source object listing must be an array");
  }

  const signature = items
    .filter((item) => typeof item?.Key === "string" && item.Key.length > 0 && !item.Key.endsWith("/"))
    .map(signatureTuple)
    .sort((a, b) => Buffer.compare(Buffer.from(a[0], "utf8"), Buffer.from(b[0], "utf8")));

  const hash = createHash("sha256");
  hash.update("[");
  signature.forEach((tuple, index) => updateHash(hash, tuple, index === 0));
  hash.update("]");
  return hash.digest("hex");
}
