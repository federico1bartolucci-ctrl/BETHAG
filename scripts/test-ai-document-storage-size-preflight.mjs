import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  AI_DOCUMENT_MAX_FILE_BYTES,
  AI_DOCUMENT_MAX_TOTAL_BYTES,
  downloadAiDocumentWithByteLimit,
} from "../supabase/functions/_shared/ai-document-request-limits.js";

function fakeStorage({ size, infoError = null, signedUrlError = null, infoThrows = false } = {}) {
  const calls = { info: 0, signed: 0 };
  return {
    calls,
    async info(path) {
      calls.info += 1;
      assert.equal(path, "workspace-a/invoice.pdf");
      if (infoThrows) throw new Error("private info transport detail");
      return infoError
        ? { data: null, error: infoError }
        : { data: { size, contentType: "application/pdf" }, error: null };
    },
    async createSignedUrl(path, expiresIn) {
      calls.signed += 1;
      assert.equal(path, "workspace-a/invoice.pdf");
      assert.equal(expiresIn, 60);
      return signedUrlError
        ? { data: null, error: signedUrlError }
        : { data: { signedUrl: "https://signed.invalid/object" }, error: null };
    },
  };
}

const oversizedStorage = fakeStorage({ size: AI_DOCUMENT_MAX_FILE_BYTES + 1 });
let oversizedFetchCalls = 0;
const oversized = await downloadAiDocumentWithByteLimit(
  oversizedStorage,
  async () => { oversizedFetchCalls += 1; throw new Error("must not fetch"); },
  "workspace-a/invoice.pdf",
  0,
);
assert.equal(oversized.allowed, false);
assert.equal(oversized.code, "AI_DOCUMENT_FILE_TOO_LARGE");
assert.equal(oversizedStorage.calls.info, 1);
assert.equal(oversizedStorage.calls.signed, 0);
assert.equal(oversizedFetchCalls, 0);

const aggregateStorage = fakeStorage({ size: 101 });
let aggregateFetchCalls = 0;
const aggregate = await downloadAiDocumentWithByteLimit(
  aggregateStorage,
  async () => { aggregateFetchCalls += 1; throw new Error("must not fetch"); },
  "workspace-a/invoice.pdf",
  AI_DOCUMENT_MAX_TOTAL_BYTES - 100,
);
assert.equal(aggregate.allowed, false);
assert.equal(aggregate.code, "AI_DOCUMENT_BATCH_TOO_LARGE");
assert.equal(aggregateStorage.calls.signed, 0);
assert.equal(aggregateFetchCalls, 0);

const invalidMetadataStorage = fakeStorage({ size: "4096" });
const invalidMetadata = await downloadAiDocumentWithByteLimit(
  invalidMetadataStorage,
  async () => { throw new Error("must not fetch"); },
  "workspace-a/invoice.pdf",
  0,
);
assert.equal(invalidMetadata.allowed, false);
assert.equal(invalidMetadata.code, "AI_DOCUMENT_STORAGE_METADATA_INVALID");
assert.equal(invalidMetadataStorage.calls.signed, 0);

const unavailableStorage = fakeStorage({ infoError: new Error("private storage detail") });
const unavailable = await downloadAiDocumentWithByteLimit(
  unavailableStorage,
  async () => { throw new Error("must not fetch"); },
  "workspace-a/invoice.pdf",
  0,
);
assert.equal(unavailable.allowed, false);
assert.equal(unavailable.status, 502);
assert.equal(unavailable.code, "AI_DOCUMENT_STORAGE_METADATA_UNAVAILABLE");
assert.equal(unavailableStorage.calls.signed, 0);

const throwingInfoStorage = fakeStorage({ size: 4, infoThrows: true });
const throwingInfo = await downloadAiDocumentWithByteLimit(
  throwingInfoStorage,
  async () => { throw new Error("must not fetch"); },
  "workspace-a/invoice.pdf",
  0,
);
assert.equal(throwingInfo.code, "AI_DOCUMENT_STORAGE_METADATA_UNAVAILABLE");
assert.equal(throwingInfoStorage.calls.signed, 0);

const signedUrlErrorStorage = fakeStorage({ size: 4, signedUrlError: new Error("private signing detail") });
const signedUrlError = await downloadAiDocumentWithByteLimit(
  signedUrlErrorStorage,
  async () => { throw new Error("must not fetch"); },
  "workspace-a/invoice.pdf",
  0,
);
assert.equal(signedUrlError.code, "AI_DOCUMENT_STORAGE_SIGNED_URL_FAILED");

const successfulStorage = fakeStorage({ size: 4 });
let observedSignal = null;
const successful = await downloadAiDocumentWithByteLimit(
  successfulStorage,
  async (url, init) => {
    assert.equal(url, "https://signed.invalid/object");
    observedSignal = init.signal;
    return new Response(new Uint8Array([1, 2, 3, 4]), {
      status: 200,
      headers: { "content-type": "application/pdf" },
    });
  },
  "workspace-a/invoice.pdf",
  10,
  new AbortController().signal,
);
assert.equal(successful.allowed, true);
assert.equal(successful.blob.size, 4);
assert.equal(successful.totalBytes, 14);
assert.ok(observedSignal instanceof AbortSignal);

let oversizedStreamCancelled = false;
const boundedStreamStorage = fakeStorage({ size: 4 });
const boundedStream = await downloadAiDocumentWithByteLimit(
  boundedStreamStorage,
  async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3, 4]));
      controller.enqueue(new Uint8Array([5]));
    },
    cancel() {
      oversizedStreamCancelled = true;
    },
  }), { status: 200 }),
  "workspace-a/invoice.pdf",
  AI_DOCUMENT_MAX_TOTAL_BYTES - 4,
);
assert.equal(boundedStream.allowed, false);
assert.equal(boundedStream.code, "AI_DOCUMENT_BATCH_TOO_LARGE");
assert.equal(oversizedStreamCancelled, true);

const changedStorage = fakeStorage({ size: 4 });
const changed = await downloadAiDocumentWithByteLimit(
  changedStorage,
  async () => new Response(new Uint8Array([1, 2, 3, 4, 5]), { status: 200 }),
  "workspace-a/invoice.pdf",
  0,
);
assert.equal(changed.allowed, false);
assert.equal(changed.status, 409);
assert.equal(changed.code, "AI_DOCUMENT_STORAGE_OBJECT_CHANGED");

const downloadFailureStorage = fakeStorage({ size: 4 });
const downloadFailure = await downloadAiDocumentWithByteLimit(
  downloadFailureStorage,
  async () => { throw new Error("private signed-url transport detail"); },
  "workspace-a/invoice.pdf",
  0,
);
assert.equal(downloadFailure.allowed, false);
assert.equal(downloadFailure.code, "AI_DOCUMENT_STORAGE_DOWNLOAD_FAILED");

for (const path of [
  "../supabase/functions/bethag-ai-document/index.ts",
  "../supabase/functions/bethag-ai-condominium/index.ts",
]) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  assert.match(source, /downloadAiDocumentWithByteLimit/);
  assert.match(source, /downloadAiDocumentWithByteLimit\([\s\S]*?aiProcessingDeadline\.fetch[\s\S]*?storagePath[\s\S]*?totalDownloadedBytes[\s\S]*?req\.signal/);
  assert.doesNotMatch(source, /\.storage\.from\(["']bethag-documents["']\)\.download\(/);
  const boundedDownload = source.indexOf("downloadAiDocumentWithByteLimit(");
  const failureGuard = source.indexOf("downloadResult.allowed", boundedDownload);
  const providerUpload = source.indexOf("https://api.openai.com/v1/files", boundedDownload);
  assert.ok(boundedDownload >= 0);
  assert.ok(failureGuard > boundedDownload);
  assert.ok(providerUpload > failureGuard,
    "Storage size and streaming checks must finish before any OpenAI upload");
}

console.log("PASS runtime: oversized AI Storage objects are rejected from authoritative metadata before signed download or Blob materialization.");
console.log("PASS runtime: aggregate AI document size is preflighted before signed download.");
console.log("PASS runtime: streamed Storage bytes are capped and cancelled when the aggregate limit is exceeded.");
console.log("PASS runtime: changed Storage object size is rejected before OpenAI upload.");
console.log("PASS runtime: both AI Edge Functions use signed, deadline-aware, byte-bounded Storage streaming.");
