import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { iterateStorageObjects, listAllStorageObjects } from "./storage-backup-list-all.mjs";

class FakeListObjectsV2Command {
  constructor(input) {
    this.input = input;
  }
}

function fakeClient(pages) {
  const remaining = [...pages];
  const requests = [];
  return {
    requests,
    async send(command) {
      requests.push(command.input);
      if (remaining.length === 0) throw new Error("Unexpected extra ListObjectsV2 request");
      const page = remaining.shift();
      if (page instanceof Error) throw page;
      return page;
    },
  };
}

async function legacyListAll(client, bucket, prefix) {
  const objects = [];
  let continuationToken;
  do {
    const page = await client.send(new FakeListObjectsV2Command({
      Bucket: bucket, Prefix: prefix, ContinuationToken: continuationToken,
    }));
    objects.push(...(page.Contents || []));
    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (continuationToken);
  return objects;
}

// Reproduce the old defect: a truncated page without a token was accepted as complete.
const legacyPartial = await legacyListAll(
  fakeClient([{ IsTruncated: true, Contents: [{ Key: "only-first-page.pdf" }] }]),
  "bethag-documents",
);
assert.deepEqual(legacyPartial, [{ Key: "only-first-page.pdf" }],
  "the previous implementation incorrectly returned a partial inventory");
await assert.rejects(
  listAllStorageObjects(
    fakeClient([{ IsTruncated: true, Contents: [{ Key: "only-first-page.pdf" }] }]),
    "bethag-documents",
    undefined,
    FakeListObjectsV2Command,
  ),
  /omitted NextContinuationToken/,
);

// The previous paginator ignored contradictory KeyCount metadata and could accept a partial empty inventory.
const legacyKeyCountMismatch = await legacyListAll(
  fakeClient([{ IsTruncated: false, KeyCount: 1, Contents: [] }]),
  "bethag-documents",
);
assert.deepEqual(legacyKeyCountMismatch, [],
  "the previous implementation incorrectly accepted a non-empty inventory as empty");
await assert.rejects(
  listAllStorageObjects(
    fakeClient([{ IsTruncated: false, KeyCount: 1, Contents: [] }]),
    "bethag-documents", undefined, FakeListObjectsV2Command,
  ),
  /inconsistent KeyCount metadata/,
);
await assert.rejects(
  listAllStorageObjects(
    fakeClient([{ IsTruncated: false, KeyCount: 0, Contents: [{ Key: "unexpected.pdf" }] }]),
    "bethag-documents", undefined, FakeListObjectsV2Command,
  ),
  /inconsistent KeyCount metadata/,
);
for (const KeyCount of [-1, 1001, "1", null, 1.5]) {
  await assert.rejects(
    listAllStorageObjects(
      fakeClient([{ IsTruncated: false, KeyCount, Contents: [] }]),
      "bethag-documents", undefined, FakeListObjectsV2Command,
    ),
    /inconsistent KeyCount metadata/,
  );
}

// Unique continuation tokens cannot make a malformed provider listing run forever.
const unboundedPages = [
  { IsTruncated: true, KeyCount: 0, NextContinuationToken: "unique-token-1", Contents: [] },
  { IsTruncated: true, KeyCount: 0, NextContinuationToken: "unique-token-2", Contents: [] },
  { IsTruncated: true, KeyCount: 0, NextContinuationToken: "unique-token-3", Contents: [] },
  { IsTruncated: false, KeyCount: 0, Contents: [] },
];
const legacyUnboundedClient = fakeClient(unboundedPages);
assert.deepEqual(await legacyListAll(legacyUnboundedClient, "bethag-documents"), []);
assert.equal(legacyUnboundedClient.requests.length, 4,
  "the previous paginator kept requesting pages while every continuation token was unique");

const boundedClient = fakeClient(unboundedPages);
await assert.rejects(
  listAllStorageObjects(
    boundedClient, "bethag-documents", undefined, FakeListObjectsV2Command, { maxPages: 2 },
  ),
  /exceeded the maximum page count/,
);
assert.equal(boundedClient.requests.length, 2,
  "the bounded paginator must stop before requesting a page beyond its configured limit");
for (const maxPages of [0, -1, 1.5, 10_001, Number.MAX_SAFE_INTEGER + 1]) {
  await assert.rejects(
    listAllStorageObjects(
      fakeClient([{ IsTruncated: false, KeyCount: 0, Contents: [] }]),
      "bethag-documents", undefined, FakeListObjectsV2Command, { maxPages },
    ),
    /maxPages must be an integer/,
  );
}

// Normal pagination returns every page and explicitly requests the S3 maximum page size.
const normalClient = fakeClient([
  { IsTruncated: true, NextContinuationToken: "opaque-token-1", Contents: [{ Key: "a.pdf" }] },
  { IsTruncated: false, Contents: [{ Key: "b.pdf" }] },
]);
const allObjects = await listAllStorageObjects(
  normalClient, "bethag-documents", undefined, FakeListObjectsV2Command,
);
assert.deepEqual(allObjects.map((item) => item.Key), ["a.pdf", "b.pdf"]);
assert.equal(normalClient.requests[0].MaxKeys, 1000);
assert.equal(normalClient.requests[1].ContinuationToken, "opaque-token-1");
assert.equal("Prefix" in normalClient.requests[0], false);

// Empty inventories are valid when the service explicitly reports a final page.
assert.deepEqual(
  await listAllStorageObjects(
    fakeClient([{ IsTruncated: false }]), "bethag-documents", "", FakeListObjectsV2Command,
  ),
  [],
);

// A repeated token or a token cycle must fail rather than loop indefinitely.
await assert.rejects(
  listAllStorageObjects(fakeClient([
    { IsTruncated: true, NextContinuationToken: "token-a", Contents: [] },
    { IsTruncated: true, NextContinuationToken: "token-a", Contents: [] },
  ]), "bethag-documents", undefined, FakeListObjectsV2Command),
  /repeated a continuation token/,
);
await assert.rejects(
  listAllStorageObjects(fakeClient([
    { IsTruncated: true, NextContinuationToken: "token-a", Contents: [] },
    { IsTruncated: true, NextContinuationToken: "token-b", Contents: [] },
    { IsTruncated: true, NextContinuationToken: "token-a", Contents: [] },
  ]), "bethag-documents", undefined, FakeListObjectsV2Command),
  /repeated a continuation token/,
);

// Duplicate keys across pages make the inventory ambiguous and must fail closed.
await assert.rejects(
  listAllStorageObjects(fakeClient([
    { IsTruncated: true, NextContinuationToken: "token-a", Contents: [{ Key: "same.pdf" }] },
    { IsTruncated: false, Contents: [{ Key: "same.pdf" }] },
  ]), "bethag-documents", undefined, FakeListObjectsV2Command),
  /duplicate object key/,
);

// Malformed pagination metadata or contents must never be interpreted as an empty final page.
await assert.rejects(
  listAllStorageObjects(fakeClient([{ Contents: [] }]), "bethag-documents", undefined, FakeListObjectsV2Command),
  /omitted the IsTruncated boolean/,
);
await assert.rejects(
  listAllStorageObjects(fakeClient([{ IsTruncated: false, Contents: {} }]), "bethag-documents", undefined, FakeListObjectsV2Command),
  /malformed or oversized Contents/,
);
await assert.rejects(
  listAllStorageObjects(
    fakeClient([{ IsTruncated: false, Contents: new Array(1001).fill({ Key: "too-many.pdf" }) }]),
    "bethag-documents", undefined, FakeListObjectsV2Command,
  ),
  /malformed or oversized Contents/,
);
await assert.rejects(
  listAllStorageObjects(fakeClient([{ IsTruncated: false, Contents: [{ Size: 12 }] }]), "bethag-documents", undefined, FakeListObjectsV2Command),
  /without a valid key/,
);
await assert.rejects(
  listAllStorageObjects(fakeClient([new Error("S3 listing unavailable")]), "bethag-documents", undefined, FakeListObjectsV2Command),
  /S3 listing unavailable/,
);

// The production iterator yields each page before requesting the next one.
const streamingClient = fakeClient([
  { IsTruncated: true, NextContinuationToken: "stream-token-1", Contents: [{ Key: "a.pdf" }, { Key: "b.pdf" }] },
  { IsTruncated: false, Contents: [{ Key: "c.pdf" }] },
]);
const streamingIterator = iterateStorageObjects(
  streamingClient, "bethag-documents", undefined, FakeListObjectsV2Command,
)[Symbol.asyncIterator]();
assert.equal(streamingClient.requests.length, 0);
assert.equal((await streamingIterator.next()).value.Key, "a.pdf");
assert.equal(streamingClient.requests.length, 1, "only the first page is requested before its entries are consumed");
assert.equal((await streamingIterator.next()).value.Key, "b.pdf");
assert.equal(streamingClient.requests.length, 1, "the second page is not prefetched");
assert.equal((await streamingIterator.next()).value.Key, "c.pdf");
assert.equal(streamingClient.requests.length, 2, "the next page is fetched only when the consumer advances");
assert.equal((await streamingIterator.next()).done, true);

// The streaming iterator fails closed if a provider violates lexicographic ordering.
await assert.rejects(
  async () => {
    for await (const ignored of iterateStorageObjects(
      fakeClient([{ IsTruncated: false, Contents: [{ Key: "z.pdf" }, { Key: "a.pdf" }] }]),
      "bethag-documents", undefined, FakeListObjectsV2Command,
    )) void ignored;
  },
  /not in strictly increasing UTF-8 order/,
);

const script = await readFile("scripts/backup-supabase-storage-to-r2.mjs", "utf8");
const packageJson = JSON.parse(await readFile("package.json", "utf8"));
const workflow = await readFile(".github/workflows/storage-backup-r2.yml", "utf8");
assert.ok(script.includes('import { iterateStorageObjects } from "./storage-backup-list-all.mjs";'));
assert.equal((script.match(/iterateStorageObjects\(/g) || []).length, 3,
  "source, destination and source-recheck inventories must all use the page-streaming paginator");
assert.doesNotMatch(script, /listAllStorageObjects/);
const pushPaths = workflow.match(/push:\s*\n\s*branches:[^\n]*\n\s*paths:\s*\n((?:\s+-[^\n]*\n?)+)/);
assert.ok(pushPaths, "reviewed backup-code changes must have a main-branch push trigger");
assert.ok(pushPaths[1].includes('"scripts/storage-backup-list-all.mjs"'),
  "changes to the paginator helper must trigger the reviewed backup-code deployment workflow");
assert.ok(packageJson.scripts.test.includes("test-storage-backup-list-pagination.mjs"),
  "the pagination regression must run through npm test");

console.log("Storage backup pagination runtime regression: PASS");
console.log("Legacy truncated listing without continuation token reproduced: PASS");
console.log("All pages and continuation tokens are consumed: PASS");
console.log("Missing/repeated/cyclic tokens and duplicate keys fail closed: PASS");
