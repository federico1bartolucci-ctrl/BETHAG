import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createAiProcessingDeadline } from "../supabase/functions/_shared/ai-processing-deadline.js";
import {
  AI_DOCUMENT_MAX_FILE_BYTES,
  AI_DOCUMENT_MAX_TOTAL_BYTES,
  downloadAiDocumentWithByteLimit,
} from "../supabase/functions/_shared/ai-document-request-limits.js";

function fakeStorage({ size, etag = '"source-etag-v1"', infoError = null, signedUrlError = null, infoThrows = false } = {}) {
  const calls = { info: 0, signed: 0 };
  return {
    calls,
    async info(path) {
      calls.info += 1;
      assert.equal(path, "workspace-a/invoice.pdf");
      if (infoThrows) throw new Error("private info transport detail");
      return infoError
        ? { data: null, error: infoError }
        : { data: { size, contentType: "application/pdf", etag }, error: null };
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

// The metadata ETag is required before a signed URL can be created.
const missingMetadataEtagStorage = fakeStorage({ size: 4, etag: null });
const missingMetadataEtag = await downloadAiDocumentWithByteLimit(
  missingMetadataEtagStorage,
  async () => { throw new Error("must not fetch"); },
  "workspace-a/invoice.pdf",
  0,
);
assert.equal(missingMetadataEtag.allowed, false);
assert.equal(missingMetadataEtag.status, 502);
assert.equal(missingMetadataEtag.code, "AI_DOCUMENT_STORAGE_IDENTITY_UNAVAILABLE");
assert.equal(missingMetadataEtagStorage.calls.signed, 0);

const weakMetadataEtagStorage = fakeStorage({ size: 4, etag: 'W/"source-etag-v1"' });
const weakMetadataEtag = await downloadAiDocumentWithByteLimit(
  weakMetadataEtagStorage,
  async () => { throw new Error("must not fetch"); },
  "workspace-a/invoice.pdf",
  0,
);
assert.equal(weakMetadataEtag.allowed, false);
assert.equal(weakMetadataEtag.code, "AI_DOCUMENT_STORAGE_IDENTITY_UNAVAILABLE");
assert.equal(weakMetadataEtagStorage.calls.signed, 0);

// RFC entity-tag opaque values exclude controls, SP, DEL and embedded DQUOTE.
// The previous normalizer rejected only CR/LF and accepted the other malformed bytes.
for (const invalidCharacter of [
  String.fromCharCode(0x00),
  String.fromCharCode(0x09),
  String.fromCharCode(0x1f),
  String.fromCharCode(0x20),
  String.fromCharCode(0x7f),
  '"',
]) {
  const invalidEtag = `"source${invalidCharacter}etag"`;
  const invalidEtagStorage = fakeStorage({ size: 4, etag: invalidEtag });
  let invalidEtagFetchCalls = 0;
  const invalidEtagResult = await downloadAiDocumentWithByteLimit(
    invalidEtagStorage,
    async () => {
      invalidEtagFetchCalls += 1;
      throw new Error("invalid ETag must be rejected before signed download");
    },
    "workspace-a/invoice.pdf",
    0,
  );
  assert.equal(invalidEtagResult.allowed, false, JSON.stringify(invalidEtag));
  assert.equal(invalidEtagResult.code, "AI_DOCUMENT_STORAGE_IDENTITY_UNAVAILABLE");
  assert.equal(invalidEtagStorage.calls.signed, 0);
  assert.equal(invalidEtagFetchCalls, 0);
}

// A malformed response ETag must be rejected before acquiring a body reader.
let invalidResponseEtagCancelCalls = 0;
let invalidResponseEtagReaderCalls = 0;
const malformedResponseEtag = `"response${String.fromCharCode(0)}etag"`;
const invalidResponseEtag = await downloadAiDocumentWithByteLimit(
  fakeStorage({ size: 4 }),
  async () => ({
    ok: true,
    headers: { get: (name) => name.toLowerCase() === "etag" ? malformedResponseEtag : null },
    body: {
      cancel() { invalidResponseEtagCancelCalls += 1; },
      getReader() {
        invalidResponseEtagReaderCalls += 1;
        throw new Error("malformed ETag must be rejected before reading");
      },
    },
  }),
  "workspace-a/invoice.pdf",
  0,
);
assert.equal(invalidResponseEtag.allowed, false);
assert.equal(invalidResponseEtag.code, "AI_DOCUMENT_STORAGE_IDENTITY_UNAVAILABLE");
assert.equal(invalidResponseEtagCancelCalls, 1);
assert.equal(invalidResponseEtagReaderCalls, 0);
console.log("PASS runtime: malformed Storage ETags containing controls, SP, DEL or embedded quotes fail closed before download or body reads.");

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
      headers: { "content-type": "application/pdf", etag: '"source-etag-v1"' },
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
  }), { status: 200, headers: { etag: '"source-etag-v1"' } }),
  "workspace-a/invoice.pdf",
  AI_DOCUMENT_MAX_TOTAL_BYTES - 4,
);
assert.equal(boundedStream.allowed, false);
assert.equal(boundedStream.code, "AI_DOCUMENT_BATCH_TOO_LARGE");
assert.equal(oversizedStreamCancelled, true);

const changedStorage = fakeStorage({ size: 4 });
const changed = await downloadAiDocumentWithByteLimit(
  changedStorage,
  async () => new Response(new Uint8Array([1, 2, 3, 4, 5]), { status: 200, headers: { etag: '"source-etag-v1"' } }),
  "workspace-a/invoice.pdf",
  0,
);
assert.equal(changed.allowed, false);
assert.equal(changed.status, 409);
assert.equal(changed.code, "AI_DOCUMENT_STORAGE_OBJECT_CHANGED");

// Same-size replacement between info() and the signed GET must fail before
// any bytes are consumed or a Blob is created.
let replacedBodyCancelled = false;
const replacedObjectStorage = fakeStorage({ size: 4, etag: '"source-etag-v1"' });
const replacedObject = await downloadAiDocumentWithByteLimit(
  replacedObjectStorage,
  async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3, 4]));
    },
    cancel() {
      replacedBodyCancelled = true;
    },
  }), { status: 200, headers: { etag: '"source-etag-v2"' } }),
  "workspace-a/invoice.pdf",
  0,
);
assert.equal(replacedObject.allowed, false);
assert.equal(replacedObject.status, 409);
assert.equal(replacedObject.code, "AI_DOCUMENT_STORAGE_OBJECT_CHANGED");
assert.equal(replacedBodyCancelled, true);

// A successful response without an ETag is not sufficient proof of object identity.
let missingResponseEtagBodyCancelled = false;
const missingResponseEtag = await downloadAiDocumentWithByteLimit(
  fakeStorage({ size: 4 }),
  async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3, 4]));
    },
    cancel() {
      missingResponseEtagBodyCancelled = true;
    },
  }), { status: 200 }),
  "workspace-a/invoice.pdf",
  0,
);
assert.equal(missingResponseEtag.allowed, false);
assert.equal(missingResponseEtag.status, 502);
assert.equal(missingResponseEtag.code, "AI_DOCUMENT_STORAGE_IDENTITY_UNAVAILABLE");
assert.equal(missingResponseEtagBodyCancelled, true);

const downloadFailureStorage = fakeStorage({ size: 4 });
const downloadFailure = await downloadAiDocumentWithByteLimit(
  downloadFailureStorage,
  async () => { throw new Error("private signed-url transport detail"); },
  "workspace-a/invoice.pdf",
  0,
);
assert.equal(downloadFailure.allowed, false);
assert.equal(downloadFailure.code, "AI_DOCUMENT_STORAGE_DOWNLOAD_FAILED");

const infoDisconnect = new AbortController();
let infoTransportSignal = null;
let infoSignedUrlCalls = 0;
const infoDeadline = createAiProcessingDeadline(async (_input, init) => {
  infoTransportSignal = init.signal;
  return new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
  });
}, { maxDurationMs: 1000, signal: infoDisconnect.signal });
infoDeadline.start();
const storageInfoDisconnect = {
  async info() {
    await infoDeadline.fetch("https://supabase.invalid/storage/object/info/workspace-a/invoice.pdf", {
      headers: { "x-sdk-operation": "storage-info" },
    });
    return { data: { size: 4, contentType: "application/pdf", etag: '"source-etag-v1"' }, error: null };
  },
  async createSignedUrl() {
    infoSignedUrlCalls += 1;
    return { data: { signedUrl: "https://signed.invalid/object" }, error: null };
  },
};
const infoPending = downloadAiDocumentWithByteLimit(
  storageInfoDisconnect,
  infoDeadline.fetch,
  "workspace-a/invoice.pdf",
  0,
  infoDisconnect.signal,
);
await new Promise((resolve) => setTimeout(resolve, 0));
infoDisconnect.abort(new DOMException("client disconnected during Storage info", "AbortError"));
const infoAbortResult = await infoPending;
assert.equal(infoAbortResult.code, "AI_DOCUMENT_STORAGE_METADATA_UNAVAILABLE");
assert.equal(infoTransportSignal.aborted, true);
assert.equal(infoSignedUrlCalls, 0);
console.log("PASS runtime: client disconnect cancels Storage metadata lookup before signed URL creation.");

const signedDisconnect = new AbortController();
let signedTransportSignal = null;
let signedObjectFetchCalls = 0;
const signedDeadline = createAiProcessingDeadline(async (_input, init) => {
  signedTransportSignal = init.signal;
  return new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
  });
}, { maxDurationMs: 1000, signal: signedDisconnect.signal });
signedDeadline.start();
const storageSigningDisconnect = {
  async info() {
    return { data: { size: 4, contentType: "application/pdf", etag: '"source-etag-v1"' }, error: null };
  },
  async createSignedUrl() {
    await signedDeadline.fetch("https://supabase.invalid/storage/object/sign/workspace-a/invoice.pdf", {
      headers: { "x-sdk-operation": "storage-sign" },
    });
    return { data: { signedUrl: "https://signed.invalid/object" }, error: null };
  },
};
const signedPending = downloadAiDocumentWithByteLimit(
  storageSigningDisconnect,
  (...args) => {
    signedObjectFetchCalls += 1;
    return signedDeadline.fetch(...args);
  },
  "workspace-a/invoice.pdf",
  0,
  signedDisconnect.signal,
);
await new Promise((resolve) => setTimeout(resolve, 0));
signedDisconnect.abort(new DOMException("client disconnected during signed URL creation", "AbortError"));
const signedAbortResult = await signedPending;
assert.equal(signedAbortResult.code, "AI_DOCUMENT_STORAGE_SIGNED_URL_FAILED");
assert.equal(signedTransportSignal.aborted, true);
assert.equal(signedObjectFetchCalls, 0);
console.log("PASS runtime: client disconnect cancels Storage signed-URL creation before object download.");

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
console.log("PASS runtime: same-size Storage object replacement is rejected by ETag before any response bytes are consumed.");
console.log("PASS runtime: missing Storage object identity validators fail closed before OpenAI upload.");
console.log("PASS runtime: both AI Edge Functions use signed, deadline-aware, byte-bounded Storage streaming.");
