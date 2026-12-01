import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

const CLEANUP_ATTEMPTS = 3;
function asReadable(body) {
  if (body && typeof body[Symbol.asyncIterator] === "function") return body;
  if (body && typeof body.transformToWebStream === "function") return Readable.fromWeb(body.transformToWebStream());
  if (body && typeof body.transformToByteArray === "function") {
    return Readable.from((async function* () { yield Buffer.from(await body.transformToByteArray()); })());
  }
  if (Buffer.isBuffer(body) || body instanceof Uint8Array) return Readable.from([Buffer.from(body)]);
  throw new Error("R2 restore source object did not contain a readable body");
}
async function removeStagingDirectory(directory, removeDirectory) {
  let lastError;
  for (let attempt = 1; attempt <= CLEANUP_ATTEMPTS; attempt += 1) {
    try {
      await removeDirectory(directory, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
      return;
    } catch (error) { lastError = error; }
  }
  throw lastError;
}
export async function stageVerifiedRestoreObjects({
  client, bucket, GetObjectCommand, manifestObjects, manifestStore,
  tempRoot = tmpdir(), removeDirectory = rm,
}) {
  const storeMode = manifestStore && typeof manifestStore.iterateObjects === "function" &&
    typeof manifestStore.setStagedPath === "function";
  if (!client || typeof client.send !== "function" || typeof bucket !== "string" || !bucket.trim() ||
      typeof GetObjectCommand !== "function" || (!storeMode && !Array.isArray(manifestObjects)) ||
      typeof tempRoot !== "string" || !tempRoot.trim() || typeof removeDirectory !== "function") {
    throw new TypeError("R2 restore staging requires a client, bucket, GetObject command, manifest source, temp directory and cleanup function");
  }
  let totalBytes = storeMode ? manifestStore.totalBytes : 0;
  const expectedCount = storeMode ? manifestStore.objectCount : manifestObjects.length;
  if (!storeMode) {
    for (const item of manifestObjects) {
      if (!item || typeof item.blob_key !== "string" || !item.blob_key ||
          !/^[a-f0-9]{64}$/.test(item.sha256) || !Number.isSafeInteger(item.size) || item.size < 0) {
        throw new Error("Manifest contains an invalid source blob entry");
      }
      totalBytes += item.size;
      if (!Number.isSafeInteger(totalBytes)) throw new Error("Manifest total restore size exceeds the safe integer range");
    }
  }
  const disk = await statfs(tempRoot);
  const availableBytes = Number(disk.bavail) * Number(disk.bsize);
  if (!Number.isFinite(availableBytes) || availableBytes < totalBytes) {
    throw new Error("Insufficient temporary disk space to stage and verify all R2 restore blobs before target writes");
  }
  const directory = await mkdtemp(join(tempRoot, "bethag-r2-restore-"));
  const stagedObjects = storeMode ? null : [];
  let index = 0;
  try {
    const sourceObjects = storeMode ? manifestStore.iterateObjects() : manifestObjects;
    for await (const row of sourceObjects) {
      const item = storeMode ? row.item : row;
      const ordinal = storeMode ? row.ordinal : index;
      const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: item.blob_key }));
      if (response?.ContentLength !== undefined && response?.ContentLength !== null) {
        const declaredContentLength = Number(response.ContentLength);
        if (!Number.isSafeInteger(declaredContentLength) || declaredContentLength !== item.size) {
          throw new Error("R2 restore source ContentLength does not match the manifest for " + JSON.stringify(item.key));
        }
      }
      const source = asReadable(response?.Body);
      const digest = createHash("sha256");
      let size = 0;
      const meter = new Transform({
        transform(chunk, encoding, callback) {
          try {
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += bytes.length;
            if (!Number.isSafeInteger(size)) throw new Error("R2 restore source object exceeds the safe byte-count range");
            if (size > item.size) {
              throw new Error("R2 restore source object exceeds its manifest-declared size for " + JSON.stringify(item.key));
            }
            digest.update(bytes);
            callback(null, bytes);
          } catch (error) { callback(error); }
        },
      });
      const path = join(directory, String(ordinal).padStart(10, "0") + ".blob");
      await pipeline(source, meter, createWriteStream(path, { flags: "wx", mode: 0o600 }));
      const actualDigest = digest.digest("hex");
      if (size !== item.size || actualDigest !== item.sha256) {
        throw new Error("Blob integrity verification failed for source key " + JSON.stringify(item.key));
      }
      if (storeMode) manifestStore.setStagedPath(ordinal, path);
      else stagedObjects.push({ item, path });
      index += 1;
    }
    if (index !== expectedCount) throw new Error("Restore staging object count does not match the manifest");
  } catch (error) {
    try { await removeStagingDirectory(directory, removeDirectory); }
    catch (cleanupError) {
      const combined = new AggregateError(
        [error, cleanupError],
        "R2 restore staging failed and temporary-directory cleanup also failed after " +
          CLEANUP_ATTEMPTS + " attempts; sensitive staged files may remain at " + directory,
        { cause: error },
      );
      combined.stagingDirectory = directory;
      throw combined;
    }
    throw error;
  }
  let cleaned = false;
  return {
    stagedObjects, objectCount: index, totalBytes,
    cleanup: async () => {
      if (cleaned) return;
      await removeStagingDirectory(directory, removeDirectory);
      cleaned = true;
    },
  };
}
export async function* readStagedRestoreObjects(stagedObjectsOrStore) {
  if (stagedObjectsOrStore && typeof stagedObjectsOrStore.iterateStagedObjects === "function") {
    for await (const staged of stagedObjectsOrStore.iterateStagedObjects()) {
      if (!staged?.item || typeof staged.path !== "string" || !staged.path) throw new TypeError("Staged restore object is malformed");
      yield { item: staged.item, body: createReadStream(staged.path) };
    }
    return;
  }
  if (!Array.isArray(stagedObjectsOrStore)) throw new TypeError("Staged restore objects must be an array or disk-backed manifest store");
  for (const staged of stagedObjectsOrStore) {
    if (!staged?.item || typeof staged.path !== "string" || !staged.path) throw new TypeError("Staged restore object is malformed");
    yield { item: staged.item, body: createReadStream(staged.path) };
  }
}
