import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  AI_PROCESSING_DEADLINE_MS,
  AI_PROVIDER_REQUEST_TIMEOUT_MS,
  createAiProcessingDeadline,
} from "../supabase/functions/_shared/ai-processing-deadline.js";
import { requestAiProviderJson } from "../supabase/functions/_shared/ai-provider-json.js";
import { aiProviderFailure } from "../supabase/functions/_shared/ai-provider-failure.js";

assert.equal(AI_PROCESSING_DEADLINE_MS, 110_000);
assert.equal(AI_PROVIDER_REQUEST_TIMEOUT_MS, 60_000);
assert.equal(aiProviderFailure("deadline").status, 504);
assert.equal(aiProviderFailure("deadline").code, "AI_PROCESSING_DEADLINE_EXCEEDED");

for (const invalidDuration of [0, -1, 1.5, AI_PROCESSING_DEADLINE_MS + 1, Number.MAX_SAFE_INTEGER, NaN, Infinity]) {
  assert.throws(() => createAiProcessingDeadline(fetch, invalidDuration), TypeError);
}
const startOnce = createAiProcessingDeadline(fetch, 100);
startOnce.start();
assert.throws(() => startOnce.start(), TypeError);

let passthroughCalls = 0;
const notStarted = createAiProcessingDeadline(async (_input, init) => {
  passthroughCalls += 1;
  assert.equal(init?.signal, undefined);
  return new Response("ok");
}, 100);
assert.equal(notStarted.remainingMs(), null);
assert.equal(notStarted.expired(), false);
assert.equal((await notStarted.fetch("https://supabase.invalid/preflight")).status, 200);
assert.equal(passthroughCalls, 1);

let responseSignal;
let bodyFetchCalls = 0;
const bodyDeadline = createAiProcessingDeadline(async (_input, init) => {
  bodyFetchCalls += 1;
  responseSignal = init.signal;
  const body = new ReadableStream({
    start(controller) {
      init.signal.addEventListener("abort", () => controller.error(init.signal.reason), { once: true });
    },
  });
  return new Response(body, { status: 200 });
}, 35);
bodyDeadline.start();
assert.ok(bodyDeadline.remainingMs() > 0);
const response = await bodyDeadline.fetch("https://supabase.invalid/storage/object");
assert.equal(response.status, 200);
assert.ok(responseSignal instanceof AbortSignal);
const reader = response.body.getReader();
await new Promise((resolve) => setTimeout(resolve, 50));
assert.equal(responseSignal.aborted, true);
await assert.rejects(reader.read());
assert.equal(responseSignal.aborted, true);
assert.equal(bodyDeadline.expired(), true);
assert.equal(bodyDeadline.remainingMs(), 0);

await assert.rejects(
  bodyDeadline.fetch("https://supabase.invalid/after-deadline", {}),
  (error) => error?.code === "AI_PROCESSING_DEADLINE_EXCEEDED",
);
assert.equal(bodyFetchCalls, 1, "expired deadlines must reject before starting another network request");

const caller = new AbortController();
const combinedDeadline = createAiProcessingDeadline(async (_input, init) => {
  await new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
  });
  return new Response("unreachable");
}, 500);
combinedDeadline.start();
const pending = combinedDeadline.fetch("https://supabase.invalid/caller-abort", { signal: caller.signal });
caller.abort(new Error("caller disconnected"));
await assert.rejects(pending);
assert.equal(combinedDeadline.expired(), false);

const disconnectedRequest = new AbortController();
let disconnectedFetchSignal = null;
let disconnectedFetchCalls = 0;
const disconnectedDeadline = createAiProcessingDeadline(async (_input, init) => {
  disconnectedFetchCalls += 1;
  disconnectedFetchSignal = init.signal;
  return new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
  });
}, { maxDurationMs: 500, signal: disconnectedRequest.signal });
disconnectedDeadline.start();
// Supabase Storage SDK calls fetch without an operation-specific AbortSignal.
// The outer Edge Function request signal must still reach this transport.
const disconnectedFetch = disconnectedDeadline.fetch("https://supabase.invalid/storage/info", {
  headers: { "x-sdk-operation": "info" },
});
await new Promise((resolve) => setTimeout(resolve, 0));
disconnectedRequest.abort(new DOMException("client disconnected", "AbortError"));
await assert.rejects(disconnectedFetch);
assert.equal(disconnectedFetchCalls, 1);
assert.ok(disconnectedFetchSignal instanceof AbortSignal);
assert.equal(disconnectedFetchSignal.aborted, true);
assert.equal(disconnectedDeadline.expired(), false);
console.log("PASS runtime: caller disconnect aborts Supabase SDK fetches even when the SDK supplies no init.signal.");

const alreadyDisconnected = new AbortController();
alreadyDisconnected.abort(new DOMException("already disconnected", "AbortError"));
let forbiddenFetchCalls = 0;
const alreadyDisconnectedDeadline = createAiProcessingDeadline(async () => {
  forbiddenFetchCalls += 1;
  return new Response("must not execute");
}, { maxDurationMs: 500, signal: alreadyDisconnected.signal });
alreadyDisconnectedDeadline.start();
await assert.rejects(alreadyDisconnectedDeadline.fetch("https://supabase.invalid/after-disconnect"));
assert.equal(forbiddenFetchCalls, 0);

let uploadCalls = 0;
const batchDeadline = createAiProcessingDeadline(async (_input, init) => {
  uploadCalls += 1;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, 20);
    init.signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(init.signal.reason);
    }, { once: true });
  });
  return new Response(JSON.stringify({ id: "file-" + uploadCalls }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}, 55);
batchDeadline.start();

let completedUploads = 0;
for (let index = 0; index < 20; index += 1) {
  const remaining = batchDeadline.remainingMs();
  if (remaining === null || remaining < 1) break;
  const result = await requestAiProviderJson(
    batchDeadline.fetch,
    "https://api.openai.com/v1/files",
    { method: "POST" },
    "upload",
    Math.min(AI_PROVIDER_REQUEST_TIMEOUT_MS, remaining),
  );
  if (!result.ok) break;
  completedUploads += 1;
}
assert.ok(uploadCalls < 20, "a 20-file sequential upload batch must stop at the shared deadline");
assert.ok(completedUploads < 20, "the shared deadline must bound sequential provider uploads");
assert.equal(batchDeadline.expired(), true);
console.log("PASS runtime: a shared wall-clock deadline bounds sequential uploads across a 20-file AI batch.");

for (const path of [
  "../supabase/functions/bethag-ai-document/index.ts",
  "../supabase/functions/bethag-ai-condominium/index.ts",
]) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  assert.ok(source.includes('import { createAiProcessingDeadline, AI_PROVIDER_REQUEST_TIMEOUT_MS } from "../_shared/ai-processing-deadline.js"'));
  assert.ok(source.includes("createAiProcessingDeadline(fetch, { signal: req.signal })"));
  assert.ok(source.indexOf("createAiProcessingDeadline(fetch, { signal: req.signal })") < source.indexOf("createClient("), "request cancellation must be wired before the Supabase client is constructed");
  assert.match(source, /fetch:\s*aiProcessingDeadline\.fetch/);
  assert.ok(source.includes("aiProcessingDeadline.start()"));
  assert.equal(source.split("requestAiProviderJson(aiProcessingDeadline.fetch").length - 1, 2);
  assert.ok(source.includes("aiProcessingDeadline.remainingMs()"));
  assert.ok(source.includes("aiProcessingDeadline.expired()"));
  assert.ok(source.includes('aiProviderFailure("deadline")'));
  assert.ok(source.indexOf("aiProcessingDeadline.start()") < source.indexOf(".auth.getUser()"));
}

const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.equal(packageJson.scripts.test.split("scripts/test-ai-processing-total-deadline.mjs").length - 1, 1);
console.log("AI total processing deadline runtime and both Edge Function integration regressions: PASS");
