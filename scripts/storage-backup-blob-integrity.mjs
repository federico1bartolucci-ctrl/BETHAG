import { createHash } from "node:crypto";

export function toStreamingBody(body, key) {
  let stream = body;
  if (typeof stream?.[Symbol.asyncIterator] !== "function" &&
      typeof stream?.transformToWebStream === "function") {
    stream = stream.transformToWebStream();
  }
  if (!stream || typeof stream[Symbol.asyncIterator] !== "function") {
    throw new Error("Storage object response did not contain a readable streaming body for " +
      JSON.stringify(key));
  }
  return stream;
}

function toByteChunk(chunk, key) {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (ArrayBuffer.isView(chunk)) {
    return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  if (chunk instanceof ArrayBuffer) return Buffer.from(chunk);
  throw new TypeError("Storage object stream emitted a non-byte chunk for " + JSON.stringify(key));
}

export async function readBlobBodyDigest(body, key) {
  const stream = toStreamingBody(body, key);
  const hash = createHash("sha256");
  let size = 0;
  try {
    for await (const chunk of stream) {
      const bytes = toByteChunk(chunk, key);
      size += bytes.length;
      if (!Number.isSafeInteger(size)) {
        throw new Error("Storage object stream exceeds the safe byte-count range for " +
          JSON.stringify(key));
      }
      hash.update(bytes);
    }
  } catch (error) {
    stream?.destroy?.();
    throw error;
  }
  return { size, sha256: hash.digest("hex") };
}

export async function readAndVerifyBlobBody(body, expectedSha256, expectedSize, key) {
  if (!/^[a-f0-9]{64}$/.test(expectedSha256)) {
    throw new TypeError("Expected a valid SHA-256 digest for " + JSON.stringify(key));
  }
  if (!Number.isSafeInteger(expectedSize) || expectedSize < 0) {
    throw new TypeError("Expected a valid byte length for " + JSON.stringify(key));
  }

  const actual = await readBlobBodyDigest(body, key);
  if (actual.size !== expectedSize) {
    throw new Error("R2 blob read-back size mismatch for " + JSON.stringify(key) +
      ": expected " + expectedSize + ", received " + actual.size);
  }
  if (actual.sha256 !== expectedSha256) {
    throw new Error("R2 blob read-back SHA-256 mismatch for " + JSON.stringify(key));
  }
  return actual;
}
