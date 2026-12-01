import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  assertRestoreTargetComplete,
  inspectExistingRestoreTarget,
  readBodyDigest,
  restoreMissingObjects,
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

const expectedBytes = Buffer.from("12345678");
const item = {
  key: "documents/target-size-cap.bin",
  size: expectedBytes.length,
  sha256: createHash("sha256").update(expectedBytes).digest("hex"),
  content_type: "application/octet-stream",
};

function makeObservedBody(chunks, onUnexpectedNext = () => {}) {
  let index = 0;
  let returned = false;
  return {
    get returned() { return returned; },
    [Symbol.asyncIterator]() {
      return {
        async next() {
          if (index < chunks.length) {
            return { value: chunks[index++], done: false };
          }
          onUnexpectedNext();
          return { done: true };
        },
        async return() {
          returned = true;
          return { done: true };
        },
      };
    },
  };
}

function listPage() {
  return {
    IsTruncated: false,
    KeyCount: 1,
    Contents: [{ Key: item.key }],
  };
}

async function expectTargetContentLengthRejected(operation, body) {
  let bodyStarted = false;
  const responseBody = body ?? makeObservedBody([expectedBytes], () => { bodyStarted = true; });
  await assert.rejects(operation({
    ContentLength: item.size + 1,
    Body: responseBody,
  }), /ContentLength does not match the manifest/);
  assert.equal(bodyStarted, false,
    "a mismatched target ContentLength must be rejected before the body is consumed");
  assert.equal(responseBody.returned, false,
    "a body rejected from its declared ContentLength must not be iterated");
}

let unexpectedNext = false;
const oversizedStream = makeObservedBody(
  [expectedBytes, Buffer.alloc(1024 * 1024, 0x58)],
  () => { unexpectedNext = true; },
);
await assert.rejects(
  readBodyDigest(oversizedStream, { maxBytes: expectedBytes.length }),
  /exceeds its manifest-declared byte limit/,
);
assert.equal(unexpectedNext, false,
  "target digesting must stop as soon as the next chunk would exceed the manifest size");
assert.equal(oversizedStream.returned, true,
  "an over-limit target stream must be closed immediately");
console.log("PASS runtime: target object digest stops at the manifest byte ceiling without consuming later chunks.");

let preflightBodyStarted = false;
const preflightClient = {
  async send(command) {
    if (command instanceof ListObjectsV2Command) return listPage();
    if (command instanceof GetObjectCommand) {
      const body = makeObservedBody([expectedBytes], () => { preflightBodyStarted = true; });
      return { ContentLength: item.size + 1, Body: body };
    }
    throw new Error("Unexpected target preflight command");
  },
};
await assert.rejects(
  inspectExistingRestoreTarget({
    client: preflightClient,
    bucket: "recovery-bucket",
    ListObjectsV2Command,
    GetObjectCommand,
    manifestObjects: [item],
    readBodyDigest,
  }),
  /ContentLength does not match the manifest/,
);
assert.equal(preflightBodyStarted, false,
  "existing target preflight must reject an oversized declared length before reading object bytes");
console.log("PASS runtime: existing target preflight checks ContentLength before downloading the body.");

let preflightUnexpectedNext = false;
const preflightStreamingBody = makeObservedBody(
  [expectedBytes, Buffer.alloc(1024 * 1024, 0x59)],
  () => { preflightUnexpectedNext = true; },
);
const streamingPreflightClient = {
  async send(command) {
    if (command instanceof ListObjectsV2Command) return listPage();
    if (command instanceof GetObjectCommand) return { Body: preflightStreamingBody };
    throw new Error("Unexpected streaming preflight command");
  },
};
await assert.rejects(
  inspectExistingRestoreTarget({
    client: streamingPreflightClient,
    bucket: "recovery-bucket",
    ListObjectsV2Command,
    GetObjectCommand,
    manifestObjects: [item],
    readBodyDigest,
  }),
  /exceeds its manifest-declared byte limit/,
);
assert.equal(preflightUnexpectedNext, false,
  "existing target preflight must stop reading after the first over-limit chunk");
console.log("PASS runtime: existing target preflight bounds streamed bytes even when ContentLength is absent.");

let putCalls = 0;
let readAfterWriteBodyStarted = false;
const readAfterWriteClient = {
  async send(command) {
    if (command instanceof PutObjectCommand) {
      putCalls += 1;
      return {};
    }
    if (command instanceof GetObjectCommand) {
      const body = makeObservedBody([expectedBytes], () => { readAfterWriteBodyStarted = true; });
      return { ContentLength: item.size + 1, Body: body };
    }
    throw new Error("Unexpected read-after-write command");
  },
};
await assert.rejects(
  restoreMissingObjects({
    client: readAfterWriteClient,
    bucket: "recovery-bucket",
    verifiedObjects: [{ item, bytes: expectedBytes }],
    existingKeys: new Set(),
    PutObjectCommand,
    GetObjectCommand,
    readBodyDigest,
  }),
  /ContentLength does not match the manifest/,
);
assert.equal(putCalls, 1);
assert.equal(readAfterWriteBodyStarted, false,
  "read-after-write verification must reject a mismatched declared length before downloading the body");
console.log("PASS runtime: read-after-write verification enforces the manifest size before body consumption.");

let completionUnexpectedNext = false;
const completionBody = makeObservedBody(
  [expectedBytes, Buffer.alloc(1024 * 1024, 0x5a)],
  () => { completionUnexpectedNext = true; },
);
const completionClient = {
  async send(command) {
    if (command instanceof ListObjectsV2Command) return listPage();
    if (command instanceof GetObjectCommand) return { Body: completionBody };
    throw new Error("Unexpected completion verification command");
  },
};
await assert.rejects(
  assertRestoreTargetComplete({
    client: completionClient,
    bucket: "recovery-bucket",
    ListObjectsV2Command,
    GetObjectCommand,
    readBodyDigest,
    manifestObjects: [item],
  }),
  /exceeds its manifest-declared byte limit/,
);
assert.equal(completionUnexpectedNext, false,
  "final target inventory verification must stop after the manifest-declared byte limit");
console.log("PASS runtime: final target inventory verification is bounded by each manifest object size.");

for (const maxBytes of [-1, 1.5, NaN, Infinity]) {
  let consumed = false;
  const body = makeObservedBody([expectedBytes], () => { consumed = true; });
  await assert.rejects(readBodyDigest(body, { maxBytes }), TypeError);
  assert.equal(consumed, false, "invalid byte ceilings must be rejected before reading the stream");
}
console.log("PASS runtime: invalid target digest byte ceilings are rejected before stream consumption.");
